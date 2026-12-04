import { EventEmitter } from "node:events";

// In-process replacement for Postgres LISTEN/NOTIFY. Only valid while web and worker
// share one process (see startWorker). Lives on globalThis because Next can bundle this
// module separately for instrumentation, route handlers and server components.
const globalBus = globalThis as typeof globalThis & { __flyerBus?: EventEmitter };

function bus(): EventEmitter {
  if (!globalBus.__flyerBus) {
    globalBus.__flyerBus = new EventEmitter();
    globalBus.__flyerBus.setMaxListeners(0);
  }
  return globalBus.__flyerBus;
}

const JOBS = "worker_jobs";

function userChannel(userId: string): string {
  return `user:${userId}`;
}

/** Tells any open SSE streams for this user that their data changed. */
export function notifyUser(userId: string): void {
  bus().emit(userChannel(userId));
}

/** Subscribes to a user's change events; returns an unsubscribe function. */
export function onUserEvent(userId: string, listener: () => void): () => void {
  const channel = userChannel(userId);
  bus().on(channel, listener);
  return () => bus().off(channel, listener);
}

export function notifyJobs(): void {
  bus().emit(JOBS);
}

export function onJobsEnqueued(listener: () => void): () => void {
  bus().on(JOBS, listener);
  return () => bus().off(JOBS, listener);
}
