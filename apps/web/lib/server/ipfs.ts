// The picture route's fetcher (spec S2.4): a coin's metadata and then its image, each by its IPFS content id through
// one gateway, made into a small still WebP, and kept in memory. It is careful with the gateway (at most 4 requests at
// a time and 100 a minute, a pause when it answers 429) and with what a stranger's content can be (no redirect, a
// size cap read off the stream, a time limit, the bytes of a raw content id checked against its digest, the type read
// from the bytes, never SVG, and a picture decoded under sharp's pixel and time limits). A content id that gave
// nothing usable is not asked for again for a while (10 minutes, then 1 hour, 6 hours, 24 hours).
// `fetch` and the clock are handed in, so test/scan-pictures.test.ts runs it against a server on 127.0.0.1 and against
// made-up answers, never the network. No "server-only" import for the same reason; lib/server/ipfs-read.ts wires it.
import sharp from "sharp";
import { sniffImageType } from "../metadata-rules";
import { bytesMatch, cidOfUri } from "./ipfs-cid";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type MakeThumb = (bytes: Uint8Array) => Promise<Buffer>;
/** A coin's picture as served: the image's content id (the route's ETag) and the small WebP made from it. */
export type Thumb = { cid: string; bytes: Buffer };

export type PictureLimits = {
  metadataTimeoutMs: number; imageTimeoutMs: number; coldWaitMs: number; metadataMaxBytes: number; imageMaxBytes: number;
  maxInFlight: number; maxPerMinute: number; maxWaiting: number; thumbCacheBytes: number; mintCacheEntries: number; failureEntries: number;
  pauseCapMs: number; pauseDefaultMs: number; backoffMs: readonly number[];
};
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const PICTURE_LIMITS: PictureLimits = {
  metadataTimeoutMs: 8_000, imageTimeoutMs: 15_000, coldWaitMs: 20_000, metadataMaxBytes: 64 * 1024, imageMaxBytes: 8 * 1024 * 1024,
  maxInFlight: 4, maxPerMinute: 100, maxWaiting: 64, thumbCacheBytes: 8 * 1024 * 1024, mintCacheEntries: 20_000, failureEntries: 20_000,
  pauseCapMs: 15 * MINUTE, pauseDefaultMs: MINUTE, backoffMs: [10 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR],
};

/** sharp's work on a stranger's picture: the first frame only, under a pixel limit and a time limit, 96 px square. */
export const makeThumb: MakeThumb = (bytes) =>
  sharp(bytes, { pages: 1, page: 0, limitInputPixels: 40_000_000, failOn: "warning", autoOrient: true }).timeout({ seconds: 5 }).resize(96, 96, { fit: "cover" }).webp({ quality: 75 }).toBuffer();

/** The gateway may not be asked now (paused after a 429, the minute's budget spent, too many waiting): nothing is held against the content. */
class Busy extends Error {}
/** The content id gave nothing usable: it is not asked for again until its back-off ends. */
class Refused extends Error {
  constructor(readonly cid: string, why: string) { super(why); }
}

/** The body, read off the stream and stopped as soon as it passes `limit` bytes. Null when it does. */
async function readCapped(res: Response, limit: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
/** Retry-After in seconds or as a date, else the default; never longer than the cap. */
function pauseOf(header: string | null, now: number, limits: PictureLimits): number {
  const text = (header ?? "").trim();
  let ms = limits.pauseDefaultMs;
  if (/^\d{1,9}$/.test(text)) ms = Number(text) * 1000;
  else if (text) {
    const at = Date.parse(text);
    if (Number.isFinite(at)) ms = Math.max(0, at - now);
  }
  return Math.min(ms, limits.pauseCapMs);
}
/** The image's content id out of metadata JSON: `image` must name one in an accepted form. */
function imageOf(bytes: Uint8Array): string | null {
  try {
    const meta = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    const image = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as { image?: unknown }).image : undefined;
    return cidOfUri(image);
  } catch {
    return null;
  }
}

export type PictureFetcherOptions = { gateway: string; fetch: FetchLike; now: () => number; makeThumb?: MakeThumb; limits?: Partial<PictureLimits>; log?: (line: string) => void };

export class PictureFetcher {
  private readonly limits: PictureLimits;
  private readonly thumbs = new Map<string, Buffer>();
  private thumbBytes = 0;
  private readonly images = new Map<string, string>();
  private readonly failures = new Map<string, { count: number; until: number }>();
  private readonly jobs = new Map<string, Promise<Thumb | null>>();
  private readonly waiting: (() => void)[] = [];
  private asked: number[] = [];
  private inFlight = 0;
  private pausedUntil = 0;

  constructor(private readonly opts: PictureFetcherOptions) {
    this.limits = { ...PICTURE_LIMITS, ...opts.limits };
  }

  /**
   * A coin's picture from its uri: from memory when it is there, else fetched, waiting at most the cold wait (the
   * fetch goes on after that and the next request finds it). Null: the uri names no picture, the content was refused
   * or is backing off, the gateway may not be asked now, or the wait ran out.
   */
  async picture(mint: string, uri: string): Promise<Thumb | null> {
    const job = this.jobFor(mint, uri);
    if (!job) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), this.limits.coldWaitMs); });
    try {
      return await Promise.race([job, late]);
    } finally {
      clearTimeout(timer);
    }
  }
  /** What the fetcher holds, for the tests and the log. */
  state() {
    return { inFlight: this.inFlight, waiting: this.waiting.length, pausedUntil: this.pausedUntil, thumbs: this.thumbs.size, thumbBytes: this.thumbBytes, failures: new Map(this.failures) };
  }

  private jobFor(mint: string, uri: string): Promise<Thumb | null> | null {
    const known = this.images.get(mint);
    if (known) {
      const thumb = this.thumbGet(known);
      if (thumb) return Promise.resolve({ cid: known, bytes: thumb });
      if (this.backingOff(known)) return null;
    }
    const meta = known ? null : cidOfUri(uri);
    if (!known && (!meta || this.backingOff(meta))) return null;
    const running = this.jobs.get(mint);
    if (running) return running;
    const job = this.run(mint, meta, known ?? null).finally(() => this.jobs.delete(mint));
    this.jobs.set(mint, job);
    return job;
  }

  private async run(mint: string, meta: string | null, known: string | null): Promise<Thumb | null> {
    try {
      let image = known;
      if (!image) {
        const cid = meta as string;
        const json = await this.get(cid, "metadata");
        image = imageOf(json);
        if (!image) throw new Refused(cid, "the metadata names no picture in an accepted form");
        this.failures.delete(cid);
        this.remember(mint, image);
        const cached = this.thumbGet(image);
        if (cached) return { cid: image, bytes: cached };
        if (this.backingOff(image)) return null;
      }
      const bytes = await this.get(image, "image");
      if (!sniffImageType(bytes)) throw new Refused(image, "not a PNG, JPEG, GIF or WebP");
      let thumb: Buffer;
      try {
        thumb = await (this.opts.makeThumb ?? makeThumb)(bytes);
      } catch {
        throw new Refused(image, "the picture could not be decoded within the limits");
      }
      this.failures.delete(image);
      this.thumbPut(image, thumb);
      return { cid: image, bytes: thumb };
    } catch (error) {
      if (error instanceof Refused) {
        this.backOff(error.cid);
        this.opts.log?.(`scan picture: ${error.cid} refused (${error.message})`);
      }
      return null;
    }
  }

  /** One gateway request for one content id, with every check on the answer. Throws Busy or Refused. */
  private async get(cid: string, kind: "metadata" | "image"): Promise<Uint8Array> {
    await this.acquire();
    const limit = kind === "metadata" ? this.limits.metadataMaxBytes : this.limits.imageMaxBytes;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), kind === "metadata" ? this.limits.metadataTimeoutMs : this.limits.imageTimeoutMs);
    try {
      let res: Response;
      try {
        res = await this.opts.fetch(`${this.opts.gateway}/ipfs/${cid}`, { redirect: "error", signal: controller.signal, headers: { accept: kind === "metadata" ? "application/json" : "image/png, image/jpeg, image/gif, image/webp" } });
      } catch {
        throw new Refused(cid, "no answer, a redirect, or out of time");
      }
      if (res.status === 429) {
        this.pausedUntil = Math.max(this.pausedUntil, this.opts.now() + pauseOf(res.headers.get("retry-after"), this.opts.now(), this.limits));
        await res.body?.cancel().catch(() => {});
        throw new Busy("the gateway asked for a pause");
      }
      if (res.status !== 200 || res.redirected || res.type === "opaqueredirect") {
        await res.body?.cancel().catch(() => {});
        throw new Refused(cid, `status ${res.status}`);
      }
      const length = Number(res.headers.get("content-length") ?? Number.NaN);
      if (Number.isFinite(length) && length > limit) {
        await res.body?.cancel().catch(() => {});
        throw new Refused(cid, "over the size limit");
      }
      let bytes: Uint8Array | null;
      try {
        bytes = await readCapped(res, limit);
      } catch {
        throw new Refused(cid, "the answer broke off or ran out of time");
      }
      if (!bytes) throw new Refused(cid, "over the size limit");
      if (!bytesMatch(cid, bytes)) throw new Refused(cid, "the bytes are not what the content id says");
      return bytes;
    } finally {
      clearTimeout(timer);
      this.release();
    }
  }

  private async acquire(): Promise<void> {
    // A waiter woken by release() that then gives up (a pause, the minute's budget) passes the wake-up on, so the
    // free slot is not lost and the waiters behind it are never left with nothing to wake them.
    let woken = false;
    const busy = (why: string) => {
      if (woken) this.waiting.shift()?.();
      return new Busy(why);
    };
    for (;;) {
      const now = this.opts.now();
      if (now < this.pausedUntil) throw busy("paused");
      this.asked = this.asked.filter((t) => now - t < MINUTE && t <= now);
      if (this.asked.length >= this.limits.maxPerMinute) throw busy("over the minute's budget");
      if (this.inFlight < this.limits.maxInFlight) {
        this.inFlight += 1;
        this.asked.push(now);
        return;
      }
      if (this.waiting.length >= this.limits.maxWaiting) throw busy("too many waiting");
      await new Promise<void>((resolve) => this.waiting.push(resolve));
      woken = true;
    }
  }
  private release() {
    this.inFlight -= 1;
    this.waiting.shift()?.();
  }

  private backingOff(cid: string): boolean {
    const f = this.failures.get(cid);
    return f !== undefined && this.opts.now() < f.until;
  }
  private backOff(cid: string) {
    const steps = this.limits.backoffMs;
    const count = (this.failures.get(cid)?.count ?? 0) + 1;
    this.failures.delete(cid);
    this.failures.set(cid, { count, until: this.opts.now() + steps[Math.min(count, steps.length) - 1] });
    while (this.failures.size > this.limits.failureEntries) this.failures.delete(this.failures.keys().next().value as string);
  }
  private remember(mint: string, image: string) {
    this.images.delete(mint);
    this.images.set(mint, image);
    while (this.images.size > this.limits.mintCacheEntries) this.images.delete(this.images.keys().next().value as string);
  }
  private thumbGet(cid: string): Buffer | null {
    const thumb = this.thumbs.get(cid);
    if (!thumb) return null;
    this.thumbs.delete(cid);
    this.thumbs.set(cid, thumb);
    return thumb;
  }
  private thumbPut(cid: string, thumb: Buffer) {
    const old = this.thumbs.get(cid);
    if (old) {
      this.thumbBytes -= old.length;
      this.thumbs.delete(cid);
    }
    this.thumbs.set(cid, thumb);
    this.thumbBytes += thumb.length;
    while (this.thumbBytes > this.limits.thumbCacheBytes && this.thumbs.size > 1) {
      const [oldest, bytes] = this.thumbs.entries().next().value as [string, Buffer];
      this.thumbs.delete(oldest);
      this.thumbBytes -= bytes.length;
    }
  }
}
