// ─── Hope Awards Kenya 2026 — Schedule (single source of truth) ──────────────
// All server and client code must import dates from this file so the
// voting window and awards-night copy never drift apart again.

export const VOTING_START = new Date("2026-10-25T00:00:00+03:00").getTime();

// ENFORCED (server-internal) close time — the midnight that ends 8 Dec, plus
// the 15-minute management buffer: 00:15 on Wednesday 9 December (EAT).
// The public announcement says only "midnight on 8 December"; the hard server
// guard keeps accepting votes until 00:15 the following morning so that votes
// paid just before the announced close still settle. This buffer is intentional
// and is known only to management. Do NOT expose VOTING_END (or 00:15) anywhere
// in client-facing UI, meta tags, or API responses.
//
// Extended by two days at the owner's request (was midnight on 6 Dec), then
// moved to 00:15 on 9 Dec so late payment callbacks are not lost.
export const VOTING_END = new Date("2026-12-09T00:15:00+03:00").getTime();

/** Publicly displayed close time (midnight on the 8th) — UI/meta copies only. */
export const VOTING_PUBLIC_END = new Date("2026-12-08T00:00:00+03:00").getTime();

/** Short label for interpolated strings, e.g. `Awards night ${AWARDS_DATE}.` */
export const AWARDS_DATE = "12 December 2026";

// The awards-night venue is not fixed yet. Every page interpolates this string,
// so the announcement changes in one place when it is confirmed.
export const AWARDS_VENUE = "Glorius Gospel Centre Church, Kitengela";

/** Full display strings */
export const VOTING_OPEN_TEXT = "25th October 2026 (12:00 AM midnight EAT)";
export const VOTING_CLOSE_TEXT = "8th December 2026 (Midnight EAT)";
