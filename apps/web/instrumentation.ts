// Runs once when a server instance starts (Next.js calls register() before the first request is served). Its one
// job is to start the builder index's background reader (lib/groundwork/reader.ts), and only when all of these hold:
// the Node.js runtime (the reader uses the database and sharp, which the Edge runtime has not), GROUNDWORK_READER is
// exactly "true" (off by default, like every switch here), a database is configured, and this is a server and not
// `next build` (the build sets NEXT_PHASE and must never read the outside or write a row).
//
// The module is imported only inside the runtime check, as the Next.js guide has it, so no other runtime's bundle
// takes it in and a server with the switch off loads none of it. register() returns as soon as the loop is set
// going: it never waits for a tick, and no failure of the reader can stop a start.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.GROUNDWORK_READER !== "true") return;
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    if (!process.env.DATABASE_URL?.trim()) return;
    try {
      const { startReader } = await import("./lib/groundwork/reader");
      startReader();
    } catch (error) {
      console.error(`groundwork: the reader could not be started (${error instanceof Error ? error.name : "unknown"}). The site runs without it.`);
    }
  }
}
