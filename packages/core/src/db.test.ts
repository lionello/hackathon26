import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "flyerping-test-"));
process.env.DATABASE_PATH = join(dir, "test.db");
process.env.WORKER_SWEEP_HOURS = "1";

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
  assert.equal(core.markUnsent(userId, matches).length, 3);
  assert.equal(core.markUnsent(userId, matches).length, 0, "second pass is fully deduped");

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
