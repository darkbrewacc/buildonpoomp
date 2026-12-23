"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, startTransition, useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { CloseIcon, SearchIcon } from "@/components/ui/icons";
import { SEARCH } from "@/lib/copy/groundwork-screens-home";
import { INDEX_PATH, QUERY_MAX, indexPath, parseIndexPage } from "@/lib/groundwork/list";
import { scannerListHref } from "@/lib/scan-link";
import c from "./index-list.module.css";

const WAIT_MS = 300; // after the last key, before the list is asked for

// ---- What the list last said about itself, read out here: this field stays mounted while lists come and go. ----
let said = { line: "", n: 0 };
const listeners = new Set<() => void>();
const NOTHING = said;
/** Reads a line out to a screen reader. The same line twice is read twice. */
export function sayResult(line: string) {
  said = { line, n: said.n + 1 };
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

/** The words the address asks for, as the list reads them. */
const askedIn = (search: string) => parseIndexPage(Object.fromEntries(new URLSearchParams(search)));

/**
 * The index's search, in home's strip. A plain GET form to home: without scripts Enter loads the page of matches.
 * With them the list follows the typing, 300ms after the last key, keeping the filter and adding nothing to the
 * history. The field belongs to the browser (no value is held in React), so nothing typed before the page's script
 * has started is lost.
 */
export function IndexSearch() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef(0);
  const sent = useRef<string | null>(null); // the words this field last asked for, or last took from the address
  const seen = useRef<string | null>(null); // the words the address last had
  const [onScanner, setOnScanner] = useState(false); // over the coin scanner's list the field says what it searches
  const news = useSyncExternalStore(subscribe, () => said, () => NOTHING);

  const ask = useCallback((raw: string) => {
    window.clearTimeout(timer.current);
    const { pathname, search, hash } = window.location;
    const home = pathname === INDEX_PATH;
    const now = askedIn(search);
    const { q } = parseIndexPage({ q: raw });
    // Nothing to do only when no other words are still on their way: these replace them.
    if (home && q === now.q && (sent.current === null || sent.current === q)) return;
    sent.current = q;
    const to = `${indexPath({ show: home ? now.show : "all", q, from: 0 })}${hash}`;
    // From another address (the coin scanner's list) a search is a step of its own, so Back returns there.
    startTransition(() => (home ? router.replace(to, { scroll: false }) : router.push(to, { scroll: false })));
  }, [router]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const later = (event: FormEvent<HTMLInputElement>) => {
    const { value } = event.currentTarget;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => ask(value), WAIT_MS);
  };

  // The address changed: when that was not this field's own doing (Back, a link), the field shows its words.
  const follow = useCallback((q: string) => {
    const field = input.current;
    const before = seen.current;
    seen.current = q;
    // Nothing new, this field's own words arriving, or a page that opened with none (what is typed already stays).
    if (!field || q === before || q === sent.current || (before === null && q === "")) return;
    window.clearTimeout(timer.current);
    sent.current = q;
    field.value = q;
  }, []);
  useEffect(() => {
    // Words typed (or restored by the browser) before the script started, with an address that asks for none.
    const typed = input.current?.value ?? "";
    if (typed !== "" && window.location.pathname === INDEX_PATH && askedIn(window.location.search).q === "") ask(typed);
  }, [ask]);

  return (
    <form
      className={c.search} role="search" action={INDEX_PATH} method="get"
      onSubmit={(event) => { event.preventDefault(); ask(input.current?.value ?? ""); }}
      onReset={() => { ask(""); input.current?.focus(); }}
    >
      <SearchIcon className={c.searchIcon} />
      <input
        ref={input} className={c.searchInput} type="search" name="q" maxLength={QUERY_MAX} placeholder={onScanner ? SEARCH.fromScanner : SEARCH.placeholder} aria-label={SEARCH.label}
        autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="search" onInput={later}
      />
      <button type="reset" className={c.clear} aria-label={SEARCH.clear}><CloseIcon className={c.clearIcon} /></button>
      <p className="sr-only" role="status"><span key={news.n}>{news.line}</span></p>
      <Suspense fallback={null}><AddressWords onWords={follow} onScanner={setOnScanner} /></Suspense>
    </form>
  );
}

/** Reads the address's words and hands them on. On its own, so only this waits for the address and the field never does. */
function AddressWords({ onWords, onScanner }: { onWords: (q: string) => void; onScanner: (on: boolean) => void }) {
  const { q } = parseIndexPage({ q: useSearchParams().get("q") ?? undefined });
  const over = usePathname() === scannerListHref();
  useEffect(() => { onWords(q); }, [q, onWords]);
  useEffect(() => { onScanner(over); }, [over, onScanner]);
  return null;
}
