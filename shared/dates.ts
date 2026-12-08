// ─── Hope Awards Kenya 2026 — Schedule (single source of truth) ──────────────
// All server and client code must import dates from this file so the
// voting window and awards-night copy never drift apart again.
// Every date a fan reads is formatted from the timestamps below, so moving the
// schedule is one edit here and no surface needs its copy retyped.

const NAIROBI_TZ = "Africa/Nairobi";

export const VOTING_START = new Date("2026-10-25T00:00:00+03:00").getTime();

// ENFORCED (server-internal) close time — 15 minutes after the announced close.
// The public announcement says voting closes at "midnight on 8 December", which
// is the midnight that ends the 8th (00:00 on 9 Dec). The hard server guard
// keeps accepting votes until 00:15 on 9 Dec, then closes for good.
// This buffer is intentional and is known only to management. Do NOT expose
// VOTING_END (or 00:15) anywhere in client-facing UI, meta tags, or API responses.
//
// Extended by two days at the owner's request (was midnight on 6 Dec).
export const VOTING_END = new Date("2026-12-09T00:15:00+03:00").getTime();

/** Publicly displayed close time: midnight at the end of 8 Dec (00:00 on 9 Dec).
 *  Every surface prints the labels below, never this timestamp. */
export const VOTING_PUBLIC_END = new Date("2026-12-09T00:00:00+03:00").getTime();

/** Awards date, midnight EAT at the start of the day. */
export const AWARDS_DAY = new Date("2026-12-12T00:00:00+03:00").getTime();

// Hall of Fame reveal: the winners go public at 4:00 PM EAT on awards day.
// Until then `/api/hall-of-fame` answers "not yet" and no winner is named.
// Vote counts are never part of that payload, before or after the reveal.
export const HALL_OF_FAME_REVEAL = new Date("2026-12-12T16:00:00+03:00").getTime();

/** Display copy for the reveal moment — safe in UI, meta tags and API payloads. */
export const HALL_OF_FAME_REVEAL_DATE = longDate(HALL_OF_FAME_REVEAL);
export const HALL_OF_FAME_REVEAL_TEXT = `${HALL_OF_FAME_REVEAL_DATE} (${clockTime(HALL_OF_FAME_REVEAL)} EAT)`;

// The awards-night venue is not fixed yet. Every page interpolates this string,
// so the announcement changes in one place when it is confirmed.
export const AWARDS_VENUE = "Glorius Gospel Centre Church, Kitengela";

/* ── Formatting ──────────────────────────────────────────────────────────────
 * Dates are read in Nairobi time (EAT, UTC+3, no DST) so the labels match the
 * clock the audience is on, whatever the server's own timezone is. */

interface DateBits {
  day: number;
  month: string;
  monthShort: string;
  year: number;
}

function nairobiBits(ms: number): DateBits {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: NAIROBI_TZ,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).formatToParts(ms);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const month = value("month");
  return {
    day: Number(value("day")),
    month,
    monthShort: month.slice(0, 3),
    year: Number(value("year")),
  };
}

function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  switch (day % 10) {
    case 1: return `${day}st`;
    case 2: return `${day}nd`;
    case 3: return `${day}rd`;
    default: return `${day}th`;
  }
}

/** "8th December 2026" */
export function longDate(ms: number): string {
  const { day, month, year } = nairobiBits(ms);
  return `${ordinal(day)} ${month} ${year}`;
}

/** "12 Dec 2026" */
export function shortDate(ms: number): string {
  const { day, monthShort, year } = nairobiBits(ms);
  return `${day} ${monthShort} ${year}`;
}

/** "12 December 2026" — day and month, no ordinal (test ids and split cards rely on this shape). */
export function plainDate(ms: number): string {
  const { day, month, year } = nairobiBits(ms);
  return `${day} ${month} ${year}`;
}

/** "8 December" */
export function dayMonthLong(ms: number): string {
  const { day, month } = nairobiBits(ms);
  return `${day} ${month}`;
}

/** "8 Dec" */
export function dayMonthShort(ms: number): string {
  const { day, monthShort } = nairobiBits(ms);
  return `${day} ${monthShort}`;
}

/** "12:00 AM" */
export function clockTime(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: NAIROBI_TZ,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(ms);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("hour")}:${value("minute")} ${value("dayPeriod").toUpperCase()}`;
}

function isMidnight(ms: number): boolean {
  return clockTime(ms).startsWith("12:00 AM");
}

/** "Sat" — the weekday, read in Nairobi like every other label. */
export function weekdayShort(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: NAIROBI_TZ, weekday: "short" }).format(ms);
}

/* ── Voting window, as fans read it ───────────────────────────────────────── */

/** The day fans are told voting closes: the final day that the announced
 *  midnight ends. Moving VOTING_PUBLIC_END moves this label with it. */
export const VOTING_CLOSE_DAY = VOTING_PUBLIC_END - 1;

/** The day before voting opens — the last day of nominations. */
export const VOTING_ENTRIES_CLOSE_DAY = VOTING_START - 1;

export const VOTING_OPEN_DATE = longDate(VOTING_START);            // "25th October 2026"
export const VOTING_OPEN_MONTH_DAY = dayMonthLong(VOTING_START);   // "25 October"
export const VOTING_OPEN_DAY_SHORT = dayMonthShort(VOTING_START);  // "25 Oct"

export const VOTING_CLOSE_DATE = longDate(VOTING_CLOSE_DAY);           // "8th December 2026"
export const VOTING_CLOSE_MONTH_DAY = dayMonthLong(VOTING_CLOSE_DAY);  // "8 December"
export const VOTING_CLOSE_DAY_SHORT = dayMonthShort(VOTING_CLOSE_DAY); // "8 Dec"

export const AWARDS_DATE = plainDate(AWARDS_DAY);          // "12 December 2026"
export const AWARDS_DATE_SHORT = shortDate(AWARDS_DAY);   // "12 Dec 2026"
export const AWARDS_DAY_MONTH = dayMonthShort(AWARDS_DAY); // "12 Dec"
export const AWARDS_WEEKDAY_SHORT = weekdayShort(AWARDS_DAY); // "Sat"

/** The gala starts at 2:00 PM EAT — a daytime event. */
export const AWARDS_START_TIME = "2:00 PM";

/** "12 December 2026 · 2:00 PM" */
export const AWARDS_DATE_TIME = `${AWARDS_DATE} · ${AWARDS_START_TIME}`;

/** "25th October 2026 · 12:00 AM (Midnight) EAT" — countdown header. */
export const VOTING_OPEN_COUNTDOWN =
  `${VOTING_OPEN_DATE} · ${clockTime(VOTING_START)}${isMidnight(VOTING_START) ? " (Midnight)" : ""} EAT`;

/** "8th December 2026 · 12:00 AM (Midnight) EAT" — countdown header. */
export const VOTING_CLOSE_COUNTDOWN =
  `${VOTING_CLOSE_DATE} · ${clockTime(VOTING_PUBLIC_END)}${isMidnight(VOTING_PUBLIC_END) ? " (Midnight)" : ""} EAT`;

/** "25th October 2026 · Midnight EAT" — footer key dates. */
export const VOTING_OPEN_KEY_DATE =
  `${VOTING_OPEN_DATE} · ${isMidnight(VOTING_START) ? "Midnight" : clockTime(VOTING_START)} EAT`;

/** "8th December 2026 · Midnight EAT" — footer key dates. */
export const VOTING_CLOSE_KEY_DATE =
  `${VOTING_CLOSE_DATE} · ${isMidnight(VOTING_PUBLIC_END) ? "Midnight" : clockTime(VOTING_PUBLIC_END)} EAT`;

/** "25 Oct · Midnight" — countdown timeline step. */
export const VOTING_OPEN_TIMELINE =
  `${VOTING_OPEN_DAY_SHORT} · ${isMidnight(VOTING_START) ? "Midnight" : clockTime(VOTING_START)}`;

/** "8 Dec · Midnight" — countdown timeline step. */
export const VOTING_CLOSE_TIMELINE =
  `${VOTING_CLOSE_DAY_SHORT} · ${isMidnight(VOTING_PUBLIC_END) ? "Midnight" : clockTime(VOTING_PUBLIC_END)}`;

/** "Until 8 Dec · Midnt" — the live step of the countdown timeline. */
export const VOTING_CLOSE_TIMELINE_LIVE =
  `Until ${VOTING_CLOSE_DAY_SHORT} · ${isMidnight(VOTING_PUBLIC_END) ? "Midnt" : clockTime(VOTING_PUBLIC_END)}`;

/** "24 Oct" — last day of nominations, the day before voting opens. */
export const VOTING_ENTRIES_CLOSE_DAY_SHORT = dayMonthShort(VOTING_ENTRIES_CLOSE_DAY);

/** Full display strings */
export const VOTING_OPEN_TEXT = `${VOTING_OPEN_DATE} (${clockTime(VOTING_START)} midnight EAT)`;
export const VOTING_CLOSE_TEXT = `${VOTING_CLOSE_DATE} (Midnight EAT)`;
