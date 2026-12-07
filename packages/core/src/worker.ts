import { purgeExpiredCache } from "./cache.js";
import { get, run } from "./db.js";
import { sendDealDigest } from "./email/smtp.js";
import { notifyUser, onJobsEnqueued } from "./events.js";
import { JOB_RETRY_DELAY_MS, MAX_JOB_ATTEMPTS } from "./jobs.js";
import { findMatches } from "./matches.js";
import { getSearchContext, findUnsent, getUser, listWatchItems, markSent } from "./repo.js";

type LogLevel = "info" | "warn" | "error";

function log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

interface ClaimedJob {
  id: string;
  kind: string;
  user_id: string | null;
  attempts: number;
}

const globalWorker = globalThis as typeof globalThis & { __flyerWorkerStarted?: boolean };

/** Jobs that were mid-flight when the previous process died can never finish on their own. */
export function recoverRunningJobs(): number {
  return run("update worker_jobs set status = 'pending', updated_at = ? where status = 'running'", Date.now());
}

let draining = false;
let drainAgain = false;

/**
 * Starts the job loop inside the current process. Flyerping is single-instance, so the
 * worker shares the web server's process, SQLite connection and in-memory event bus.
 */
export function startWorker(): void {
  if (globalWorker.__flyerWorkerStarted) return;
  globalWorker.__flyerWorkerStarted = true;

  const sweepHours = Number(process.env.WORKER_SWEEP_HOURS ?? "6");
  log("info", "worker_starting", { sweepHours });

  const recovered = recoverRunningJobs();
  if (recovered > 0) log("warn", "worker_recovered_running_jobs", { jobs: recovered });

  onJobsEnqueued(triggerDrain);
  setInterval(() => {
    try {
      sweep();
    } catch (error) {
      log("error", "sweep_failed", { error: errorMessage(error) });
    }
  }, sweepHours * 60 * 60 * 1000).unref();

  triggerDrain();
  log("info", "worker_ready");
}

function triggerDrain(): void {
  if (draining) {
    drainAgain = true;
    return;
  }
  draining = true;
  void (async () => {
    try {
      do {
        drainAgain = false;
        await drainJobs();
      } while (drainAgain);
    } catch (error) {
      log("error", "drain_failed", { error: errorMessage(error) });
    } finally {
      draining = false;
    }
  })();
}

function sweep(): void {
  const started = Date.now();
  const now = Date.now();
  const jobs = run(
    `insert into worker_jobs(id, kind, user_id, run_after, created_at, updated_at)
     select lower(hex(randomblob(16))), 'warm-user', u.id, ?1, ?1, ?1
     from users u
     where exists (select 1 from watch_items w where w.user_id = u.id)`,
    now
  );
  log("info", "sweep_enqueued", { jobs, durationMs: Date.now() - started });
  triggerDrain();
}

function claimNextJob(): ClaimedJob | undefined {
  const now = Date.now();
  return get<ClaimedJob>(
    `update worker_jobs
     set status = 'running', attempts = attempts + 1, updated_at = ?1
     where id = (
       select id from worker_jobs
       where status = 'pending' and run_after <= ?1
       order by created_at, rowid
       limit 1
     )
     returning id, kind, user_id, attempts`,
    now
  );
}

async function drainJobs(): Promise<void> {
  let processed = 0;
  while (true) {
    const row = claimNextJob();
    if (!row) {
      if (processed > 0) log("info", "drain_done", { processed });
      return;
    }
    const jobStarted = Date.now();
    log("info", "job_claim", { jobId: row.id, kind: row.kind, userId: row.user_id, attempt: row.attempts });
    try {
      if (row.kind === "warm-user" && row.user_id) {
        await warmUser(row.user_id);
      } else {
        log("warn", "job_unknown_kind", { jobId: row.id, kind: row.kind });
      }
      const now = Date.now();
      run(
        "update worker_jobs set status = 'done', last_error = null, finished_at = ?1, updated_at = ?1 where id = ?2",
        now,
        row.id
      );
      log("info", "job_done", { jobId: row.id, kind: row.kind, userId: row.user_id, durationMs: now - jobStarted });
    } catch (error) {
      const message = errorMessage(error);
      const willRetry = row.attempts < MAX_JOB_ATTEMPTS;
      log("error", "job_failed", {
        jobId: row.id,
        kind: row.kind,
        userId: row.user_id,
        attempt: row.attempts,
        willRetry,
        durationMs: Date.now() - jobStarted,
        error: message
      });
      const now = Date.now();
      run(
        "update worker_jobs set status = ?2, run_after = ?3, last_error = ?4, updated_at = ?1 where id = ?5",
        now,
        willRetry ? "pending" : "failed",
        now + JOB_RETRY_DELAY_MS,
        message,
        row.id
      );
      if (willRetry) {
        // Nothing else would wake the loop before the retry is due.
        setTimeout(triggerDrain, JOB_RETRY_DELAY_MS).unref();
      }
    }
    // Notify after the final job status is written so a refreshed page never sees a stale "fetching".
    if (row.user_id) notifyUser(row.user_id);
    processed += 1;
  }
}

async function warmUser(userId: string): Promise<void> {
  const cacheStart = Date.now();
  const purged = purgeExpiredCache();
  log("info", "warm_cache_purged", { userId, purged, durationMs: Date.now() - cacheStart });

  const user = getUser(userId);
  if (!user) {
    log("warn", "warm_user_missing", { userId });
    return;
  }

  const watchItems = listWatchItems(userId);
  const ctx = getSearchContext(userId, user.postal_code);
  log("info", "warm_user_loaded", {
    userId,
    watchItems: watchItems.length,
    postalCode: user.postal_code,
    storeSources: Object.keys(ctx.storeIds)
  });

  if (watchItems.length === 0) {
    log("info", "warm_user_skipped_no_items", { userId });
    return;
  }

  const matchesStart = Date.now();
  const matches = await findMatches(watchItems, ctx, { cacheOnly: false });
  log("info", "warm_matches_found", { userId, matches: matches.length, durationMs: Date.now() - matchesStart });

  const netNew = findUnsent(userId, matches);
  log("info", "warm_net_new", { userId, netNew: netNew.length });

  if (netNew.length > 0) {
    const digestStart = Date.now();
    await sendDealDigest(user, netNew);
    // Only after a successful send: if it throws, the job retries and finds the same matches.
    markSent(userId, netNew);
    log("info", "warm_digest_sent", { userId, items: netNew.length, durationMs: Date.now() - digestStart });
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 500);
  return String(error).slice(0, 500);
}
