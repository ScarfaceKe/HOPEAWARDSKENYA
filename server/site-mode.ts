// ─── Site edition switch (Version A / Version B) ─────────────────────────────
// The admin panel flips the live site between Version A (the current 3rd
// Edition) and Version B (the next, non-gospel music awards edition). The
// choice lives in Postgres so it survives restarts and deploys.
//
// Reads are cached briefly in-process (like every other public list) so a busy
// page does not hit Postgres per request. Saving clears the cache, so the
// switch is reflected on the very next request in the same process. If the
// database cannot be reached the safe default is Version A — the existing
// edition — never a blank or broken site.

import { pool } from "./db";
import { apiCache, TTL_API } from "./cache";
import { parseSiteVersion, type SiteVersion } from "@shared/edition";

const CACHE_KEY = "site-version";

export async function getSiteVersion(): Promise<SiteVersion> {
  const cached = apiCache.get<SiteVersion>(CACHE_KEY);
  if (cached) return cached;
  try {
    const { rows } = await pool.query<{ version: string }>(
      "SELECT version FROM site_settings WHERE id = 1",
    );
    const version = parseSiteVersion(rows[0]?.version);
    apiCache.set(CACHE_KEY, version, TTL_API);
    return version;
  } catch (err) {
    return "A";
  }
}

export async function setSiteVersion(version: SiteVersion): Promise<SiteVersion> {
  await pool.query(
    `INSERT INTO site_settings (id, version, updated_at)
     VALUES (1, $1, NOW())
     ON CONFLICT (id) DO UPDATE
       SET version = EXCLUDED.version,
           updated_at = NOW()`,
    [version],
  );
  // Everything public (categories, nominees, capacity, edition) is cached with
  // the old edition baked in, so drop the whole short-lived cache.
  apiCache.clear();
  apiCache.set(CACHE_KEY, version, TTL_API);
  return version;
}
