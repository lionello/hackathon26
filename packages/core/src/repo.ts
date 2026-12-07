import { all, get, newId, run, transaction } from "./db.js";
import type { DealMatch, SearchContext, UserRow, WatchItem } from "./types.js";

export function upsertUser(sub: string, email: string | null): { id: string } {
  const now = Date.now();
  return get<{ id: string }>(
    `insert into users(id, consentkeys_sub, email, created_at, updated_at)
     values (?, ?, ?, ?, ?)
     on conflict(consentkeys_sub)
     do update set email = coalesce(excluded.email, users.email), updated_at = excluded.updated_at
     returning id`,
    newId(),
    sub,
    email,
    now,
    now
  )!;
}

export function getUser(userId: string): UserRow | null {
  return (
    get<UserRow>("select id, consentkeys_sub, email, postal_code from users where id = ?", userId) ?? null
  );
}

export function setUserEmail(userId: string, email: string): void {
  run("update users set email = ?, updated_at = ? where id = ?", email, Date.now(), userId);
}

export function listWatchItems(userId: string): WatchItem[] {
  return all<WatchItem>(
    "select id, user_id, query from watch_items where user_id = ? order by created_at, rowid",
    userId
  );
}

export function addWatchItem(userId: string, query: string): void {
  run("insert into watch_items(id, user_id, query, created_at) values (?, ?, ?, ?)", newId(), userId, query, Date.now());
}

export function updateWatchItem(userId: string, id: string, query: string): void {
  run("update watch_items set query = ? where id = ? and user_id = ?", query, id, userId);
}

export function removeWatchItem(userId: string, id: string): void {
  run("delete from watch_items where id = ? and user_id = ?", id, userId);
}

export function getSearchContext(userId: string, postalCode: string): SearchContext {
  const rows = all<{ source: string; store_id: string }>(
    "select source, store_id from user_stores where user_id = ?",
    userId
  );
  const storeIds: SearchContext["storeIds"] = {};
  for (const row of rows) {
    const source = row.source as keyof SearchContext["storeIds"];
    storeIds[source] = [...(storeIds[source] ?? []), row.store_id];
  }
  return { postalCode, storeIds };
}

export function saveOnboarding(
  userId: string,
  settings: { postalCode: string; wholeFoodsStore: string; sungivenStore: string }
): void {
  const now = Date.now();
  transaction(() => {
    run("update users set postal_code = ?, updated_at = ? where id = ?", settings.postalCode, now, userId);
    run("delete from user_stores where user_id = ? and source in ('wholefoods', 'sungiven')", userId);
    for (const [source, storeId] of [
      ["wholefoods", settings.wholeFoodsStore],
      ["sungiven", settings.sungivenStore]
    ] as const) {
      run(
        "insert or ignore into user_stores(id, user_id, source, store_id, created_at) values (?, ?, ?, ?, ?)",
        newId(),
        userId,
        source,
        storeId,
        now
      );
    }
  });
}

/** Returns the matches that have not been notified yet, without recording anything. */
export function findUnsent(userId: string, matches: DealMatch[]): DealMatch[] {
  return matches.filter(
    (match) =>
      !get(
        `select 1 from notifications_sent
         where user_id = ? and watch_item_id = ? and source = ? and source_item_id = ?`,
        userId,
        match.watchItem.id,
        match.item.source,
        match.item.source_item_id
      )
  );
}

/**
 * Records the matches as notified. Call this only after the digest has been delivered, so a
 * failed send is retried with the same matches instead of being silently dropped.
 */
export function markSent(userId: string, matches: DealMatch[]): void {
  const now = Date.now();
  transaction(() => {
    for (const match of matches) {
      run(
        `insert or ignore into notifications_sent(user_id, watch_item_id, source, source_item_id, sent_at)
         values (?, ?, ?, ?, ?)`,
        userId,
        match.watchItem.id,
        match.item.source,
        match.item.source_item_id,
        now
      );
    }
  });
}
