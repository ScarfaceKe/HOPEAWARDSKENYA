// ─── Hope Awards Kenya 2026 — Schedule (single source of truth) ──────────────
// All server and client code must import dates from this file so the
// voting window and awards-night copy never drift apart again.

export const VOTING_START = new Date("2026-10-25T00:00:00+03:00").getTime();

// ENFORCED (server-internal) close time — 15 minutes past public midnight.
// The public announcement says voting closes at midnight on 8 Dec; the hard
// server guard actually closes at 00:15. This buffer is intentional and is
// known only to management. Do NOT expose VOTING_END (or 00:15) anywhere in
// client-facing UI, meta tags, or API responses.
//
// Extended by two days at the owner's request (was midnight on 6 Dec).
export const VOTING_END = new Date("2026-12-08T00:15:00+03:00").getTime();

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
