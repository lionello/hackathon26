import { get, run } from "./db.js";
import type { FlyerItem, FlyerSourceName } from "./types.js";

export function cacheKey(query: string, parts: Record<string, unknown>): string {
  return JSON.stringify({ query: query.trim().toLowerCase(), ...parts });
}

export async function getCachedItems(source: FlyerSourceName, key: string): Promise<FlyerItem[] | null> {
  const row = get<{ payload: string }>(
    "select payload from source_cache where source = ? and cache_key = ? and expires_at > ?",
    source,
    key,
    Date.now()
  );
  return row ? (JSON.parse(row.payload) as FlyerItem[]) : null;
}

export async function setCachedItems(
  source: FlyerSourceName,
  key: string,
  items: FlyerItem[],
  ttlSeconds: number
): Promise<void> {
  const now = Date.now();
  run(
    `insert into source_cache(source, cache_key, payload, expires_at, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?)
     on conflict(source, cache_key)
     do update set payload = excluded.payload, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    source,
    key,
    JSON.stringify(items),
    now + ttlSeconds * 1000,
    now,
    now
  );
}

export function purgeExpiredCache(): number {
  return run("delete from source_cache where expires_at <= ?", Date.now());
}

