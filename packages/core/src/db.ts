import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { getOptionalEnv } from "./env.js";
import { schema } from "./schema.js";

// Single-instance deployment: one SQLite file, one process (web + in-process worker).
// Next may bundle this module more than once, so the connection lives on globalThis.
const globalDb = globalThis as typeof globalThis & { __flyerDb?: DatabaseSync };

const JOURNAL_MODES = ["wal", "delete", "truncate"] as const;
export type JournalMode = (typeof JOURNAL_MODES)[number];

/**
 * Reads SQLITE_JOURNAL_MODE (default "wal"). WAL needs shared memory, so it only works when the
 * file is on a local/block disk; on a network filesystem (EFS, Filestore, NFS) use "delete".
 */
export function resolveJournalMode(value: string | undefined): JournalMode {
  const mode = (value?.trim().toLowerCase() || "wal") as JournalMode;
  if (!JOURNAL_MODES.includes(mode)) {
    throw new Error(`Invalid SQLITE_JOURNAL_MODE "${value}": expected one of ${JOURNAL_MODES.join(", ")}`);
  }
  return mode;
}

export function getDb(): DatabaseSync {
  if (!globalDb.__flyerDb) {
    const path = resolve(getOptionalEnv("DATABASE_PATH") || "data/flyerping.db");
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    const journalMode = resolveJournalMode(process.env.SQLITE_JOURNAL_MODE);
    // synchronous=normal is only crash-safe with WAL; rollback-journal modes need full.
    const synchronous = journalMode === "wal" ? "normal" : "full";
    db.exec(
      `pragma journal_mode = ${journalMode}; pragma synchronous = ${synchronous}; pragma busy_timeout = 5000; pragma foreign_keys = on;`
    );
    db.exec(schema);
    globalDb.__flyerDb = db;
  }
  return globalDb.__flyerDb;
}

export function closeDb(): void {
  globalDb.__flyerDb?.close();
  delete globalDb.__flyerDb;
}

export function newId(): string {
  return randomUUID();
}

export function all<T>(sql: string, ...params: SQLInputValue[]): T[] {
  return getDb().prepare(sql).all(...params) as T[];
}

export function get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return getDb().prepare(sql).get(...params) as T | undefined;
}

/** Runs a write and returns the number of affected rows. */
export function run(sql: string, ...params: SQLInputValue[]): number {
  return Number(getDb().prepare(sql).run(...params).changes);
}

/**
 * Runs `fn` in a transaction. `fn` must be synchronous: the connection is shared by
 * every request in the process, so awaiting inside a transaction would let unrelated
 * writes land inside it.
 */
export function transaction<T>(fn: () => T): T {
  const db = getDb();
  db.exec("begin immediate");
  try {
    const result = fn();
    db.exec("commit");
    return result;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}
