import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "flyerping-test-"));
process.env.DATABASE_PATH = join(dir, "test.db");
process.env.WORKER_SWEEP_HOURS = "1";
// Nothing listens on port 1, so sending a digest fails fast and deterministically.
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "1";
process.env.MAIL_FROM = "test@example.com";

const core = await import("./index.js");

after(() => {
  core.closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const item = (id: string): import("./types.js").FlyerItem => ({
  source: "flipp",
  source_item_id: id,
  store: "Store",
  name: "Milk",
  price: 1,
  quantity: null,
  original_price: null,
  valid_from: null,
  valid_to: null,
  image_url: null,
  url: null
});

test("pragmas: foreign keys and WAL are on", () => {
  assert.equal(core.get<{ foreign_keys: number }>("pragma foreign_keys")?.foreign_keys, 1);
  assert.equal(core.get<{ journal_mode: string }>("pragma journal_mode")?.journal_mode, "wal");
});

test("resolveJournalMode defaults to wal, normalizes case and rejects unknown values", () => {
  assert.equal(core.resolveJournalMode(undefined), "wal");
  assert.equal(core.resolveJournalMode(""), "wal");
  assert.equal(core.resolveJournalMode(" DELETE "), "delete");
  assert.equal(core.resolveJournalMode("truncate"), "truncate");
  assert.throws(() => core.resolveJournalMode("off"), /Invalid SQLITE_JOURNAL_MODE/);
});

test("SQLITE_JOURNAL_MODE is applied when the database is opened", () => {
  const script = `
    const { getDb } = await import(${JSON.stringify(new URL("./db.js", import.meta.url).href)});
    const db = getDb();
    const q = (p) => Object.values(db.prepare("pragma " + p).get())[0];
    console.log(JSON.stringify({ journal: q("journal_mode"), sync: q("synchronous") }));
  `;
  const run = (mode: string) =>
    JSON.parse(
      execFileSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], {
        env: { ...process.env, SQLITE_JOURNAL_MODE: mode, DATABASE_PATH: join(dir, `${mode || "default"}.db`) },
        encoding: "utf8"
      })
    );
  assert.deepEqual(run(""), { journal: "wal", sync: 1 }, "wal + synchronous normal");
  assert.deepEqual(run("delete"), { journal: "delete", sync: 2 }, "delete + synchronous full");
});

test("upsertUser is idempotent per sub and keeps an existing email", () => {
  const a = core.upsertUser("sub-1", "a@example.com");
  const b = core.upsertUser("sub-1", null);
  assert.equal(a.id, b.id);
  assert.equal(core.getUser(a.id)?.email, "a@example.com");
  core.setUserEmail(a.id, "b@example.com");
  assert.equal(core.getUser(a.id)?.email, "b@example.com");
});

test("source cache round-trips JSON and expires", async () => {
  await core.setCachedItems("flipp", "k", [item("1")], 60);
  assert.deepEqual(await core.getCachedItems("flipp", "k"), [item("1")]);
  await core.setCachedItems("flipp", "k", [item("2")], 60);
  assert.deepEqual(await core.getCachedItems("flipp", "k"), [item("2")]);

  core.run("update source_cache set expires_at = ? where cache_key = 'k'", Date.now() - 1);
  assert.equal(await core.getCachedItems("flipp", "k"), null);
  assert.equal(core.purgeExpiredCache(), 1);
});

test("watch items keep insertion order and deleting one cascades to notifications", () => {
  const { id: userId } = core.upsertUser("sub-2", null);
  core.addWatchItem(userId, "milk");
  core.addWatchItem(userId, "eggs");
  core.addWatchItem(userId, "bread");
  const items = core.listWatchItems(userId);
  assert.deepEqual(items.map((w) => w.query), ["milk", "eggs", "bread"]);

  const matches = items.map((watchItem) => ({ watchItem, item: item("x") }));
  assert.equal(core.findUnsent(userId, matches).length, 3);
  assert.equal(core.findUnsent(userId, matches).length, 3, "finding does not record anything");
  core.markSent(userId, matches);
  core.markSent(userId, matches); // idempotent
  assert.equal(core.findUnsent(userId, matches).length, 0, "second pass is fully deduped");

  core.removeWatchItem(userId, items[0]!.id);
  const left = core.get<{ n: number }>("select count(*) n from notifications_sent where user_id = ?", userId);
  assert.equal(left?.n, 2);

  core.removeWatchItem("someone-else", items[1]!.id);
  assert.equal(core.listWatchItems(userId).length, 2, "other users cannot delete it");
});

test("saveOnboarding replaces stores and getSearchContext reads them back", () => {
  const { id: userId } = core.upsertUser("sub-3", null);
  core.saveOnboarding(userId, { postalCode: "V5K 0A1", wholeFoodsStore: "1", sungivenStore: "burnaby" });
  core.saveOnboarding(userId, { postalCode: "V5K 0A1", wholeFoodsStore: "2", sungivenStore: "vancouver" });
  const ctx = core.getSearchContext(userId, "V5K 0A1");
  assert.deepEqual(ctx.storeIds, { wholefoods: ["2"], sungiven: ["vancouver"] });
  assert.equal(core.getUser(userId)?.postal_code, "V5K 0A1");
});

test("deleting a user cascades everything", () => {
  const { id: userId } = core.upsertUser("sub-4", null);
  core.addWatchItem(userId, "tea");
  core.saveOnboarding(userId, { postalCode: "V6B 1A1", wholeFoodsStore: "1", sungivenStore: "a" });
  core.run("insert into worker_jobs(id, kind, user_id, run_after, created_at, updated_at) values ('j', 'warm-user', ?1, 0, 0, 0)", userId);
  core.run("delete from users where id = ?", userId);
  for (const table of ["watch_items", "user_stores", "worker_jobs"]) {
    assert.equal(core.get<{ n: number }>(`select count(*) n from ${table} where user_id = ?`, userId)?.n, 0, table);
  }
});

test("transaction rolls back on error", () => {
  const { id: userId } = core.upsertUser("sub-5", null);
  assert.throws(() =>
    core.transaction(() => {
      core.addWatchItem(userId, "rolled back");
      throw new Error("boom");
    })
  );
  assert.equal(core.listWatchItems(userId).length, 0);
});

test("worker runs an enqueued job, notifies the user and reports status", async () => {
  const { id: userId } = core.upsertUser("sub-6", null);
  const notified = new Promise<void>((resolve) => {
    const off = core.onUserEvent(userId, () => {
      off();
      resolve();
    });
  });
  core.startWorker();
  core.enqueueWarmUserJob(userId);
  await Promise.race([notified, new Promise((_, rej) => setTimeout(() => rej(new Error("no user event")), 5000))]);

  const [job] = core.listRecentJobs(userId);
  assert.equal(job?.status, "done");
  assert.equal(job?.attempts, 1);
  assert.ok(job?.updated_at instanceof Date);
  assert.deepEqual(core.getUserJobStatus(userId), { pending: false, lastError: null });
});

test("recoverRunningJobs requeues jobs left running by a crash", async () => {
  const { id: userId } = core.upsertUser("sub-7", null);
  core.run(
    "insert into worker_jobs(id, kind, user_id, status, attempts, run_after, created_at, updated_at) values ('stuck', 'warm-user', ?, 'running', 1, 0, 0, 0)",
    userId
  );
  assert.equal(core.recoverRunningJobs(), 1);
  assert.equal(core.listRecentJobs(userId)[0]?.status, "pending");
  core.enqueueWarmUserJob(userId); // wakes the already-started worker, which drains both jobs
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(core.listRecentJobs(userId).every((j) => j.status === "done"));
});

test("a failing job is retried later, then marked failed after the last attempt", async () => {
  const { id: userId } = core.upsertUser("sub-8", "fail@example.com");
  core.addWatchItem(userId, "milk");
  // Seed every source's cache so no network is touched; the digest email is what fails.
  await core.setCachedItems("flipp", core.cacheKey("milk", { postalCode: "V6B 1A1" }), [item("m1")], 60);
  await core.setCachedItems("wholefoods", core.cacheKey("milk", { storeIds: ["10244"] }), [], 60);
  await core.setCachedItems("sungiven", core.cacheKey("milk", { storeIds: ["vancouver"] }), [], 60);

  const nextEvent = () =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no user event")), 10000);
      const off = core.onUserEvent(userId, () => {
        clearTimeout(timer);
        off();
        resolve();
      });
    });

  let event = nextEvent();
  const before = Date.now();
  core.enqueueWarmUserJob(userId);
  await event;

  let [job] = core.listRecentJobs(userId);
  assert.equal(job?.status, "pending", "requeued for retry");
  assert.equal(job?.attempts, 1);
  assert.ok(job?.last_error);
  const delay = job!.run_after.getTime() - before;
  assert.ok(delay > 4.9 * 60_000 && delay < 5.1 * 60_000, `retry in ~5 minutes, got ${delay}ms`);
  assert.deepEqual(core.getUserJobStatus(userId), { pending: true, lastError: null });

  // A failed send must not record the match as notified, or the retry would drop the digest.
  assert.equal(core.get<{ n: number }>("select count(*) n from notifications_sent where user_id = ?", userId)?.n, 0);

  // Make the retry due on its last attempt.
  core.run("update worker_jobs set attempts = 4, run_after = 0 where user_id = ?", userId);
  event = nextEvent();
  core.enqueueWarmUserJob(userId);
  await event;

  const jobs = core.listRecentJobs(userId);
  const failed = jobs.find((j) => j.attempts === 5);
  assert.equal(failed?.status, "failed");
  assert.ok(failed?.last_error);
  const status = core.getUserJobStatus(userId);
  assert.equal(status.lastError?.message, failed?.last_error);
});

test("a successful digest records its matches so they are not sent again", async () => {
  const { id: userId } = core.upsertUser("sub-9", null); // no email: sendDealDigest is a no-op that succeeds
  core.addWatchItem(userId, "butter");
  await core.setCachedItems("flipp", core.cacheKey("butter", { postalCode: "V6B 1A1" }), [item("b1")], 60);
  await core.setCachedItems("wholefoods", core.cacheKey("butter", { storeIds: ["10244"] }), [], 60);
  await core.setCachedItems("sungiven", core.cacheKey("butter", { storeIds: ["vancouver"] }), [], 60);

  const done = new Promise<void>((resolve) => {
    const off = core.onUserEvent(userId, () => {
      off();
      resolve();
    });
  });
  core.enqueueWarmUserJob(userId);
  await done;

  assert.equal(core.listRecentJobs(userId)[0]?.status, "done");
  assert.equal(core.get<{ n: number }>("select count(*) n from notifications_sent where user_id = ?", userId)?.n, 1);
});
