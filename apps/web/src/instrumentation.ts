// Flyerping is single-instance: the worker runs inside the web server process so it can
// share the SQLite connection and the in-memory event bus (see packages/core/src/events.ts).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startWorker } = await import("@flyer-watch/core");
    startWorker();
  }
}
