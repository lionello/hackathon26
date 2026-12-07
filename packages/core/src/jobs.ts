import { all, newId, run } from "./db.js";
import { notifyJobs } from "./events.js";

export const MAX_JOB_ATTEMPTS = 5;
export const JOB_RETRY_DELAY_MS = 5 * 60 * 1000;

export function enqueueWarmUserJob(userId: string): void {
  const now = Date.now();
  run(
    "insert into worker_jobs(id, kind, user_id, run_after, created_at, updated_at) values (?, 'warm-user', ?, ?, ?, ?)",
    newId(),
    userId,
    now,
    now,
    now
  );
  notifyJobs();
}

export interface UserJobStatus {
  pending: boolean;
  lastError: { message: string; at: Date } | null;
}

interface JobStatusRow {
  status: string;
  last_error: string | null;
  updated_at: Date;
}

export interface JobRow extends JobStatusRow {
  id: string;
  attempts: number;
  run_after: Date;
  created_at: Date;
}

interface StoredJobRow {
  id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  run_after: number;
  updated_at: number;
  created_at: number;
}

export function listRecentJobs(userId: string, limit = 10): JobRow[] {
  return all<StoredJobRow>(
    `select id, status, attempts, last_error, run_after, updated_at, created_at
     from worker_jobs
     where user_id = ? and kind = 'warm-user'
     order by updated_at desc, rowid desc
     limit ?`,
    userId,
    limit
  ).map((row) => ({
    ...row,
    run_after: new Date(row.run_after),
    updated_at: new Date(row.updated_at),
    created_at: new Date(row.created_at)
  }));
}

export function getUserJobStatus(userId: string): UserJobStatus {
  return summarizeUserJobStatus(listRecentJobs(userId));
}

export function summarizeUserJobStatus(rows: JobStatusRow[]): UserJobStatus {
  const pending = rows.some((row) => row.status === "pending" || row.status === "running");
  const lastFailure = rows.find((row) => row.status === "failed" && row.last_error);
  const newerSuccess = lastFailure
    ? rows.some((row) => row.status === "done" && row.updated_at > lastFailure.updated_at)
    : false;
  return {
    pending,
    lastError: lastFailure && !newerSuccess ? { message: lastFailure.last_error!, at: lastFailure.updated_at } : null
  };
}
