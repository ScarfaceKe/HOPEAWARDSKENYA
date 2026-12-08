/**
 * Schedule invariants.
 *
 * The voting window moved twice (and a stale "after close" test fixture slipped
 * through the second move), so the shape of the schedule is now pinned here:
 * the public close is midnight EAT, the enforced close is exactly 15 minutes
 * later, and that buffer never leaks into anything a fan can read.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  VOTING_START,
  VOTING_END,
  VOTING_PUBLIC_END,
  VOTING_CLOSE_TEXT,
  VOTING_OPEN_TEXT,
  AWARDS_DATE,
  AWARDS_DATE_SHORT,
  AWARDS_DATE_TIME,
  AWARDS_START_TIME,
  VOTING_CLOSE_COUNTDOWN,
  VOTING_CLOSE_DATE,
  VOTING_CLOSE_KEY_DATE,
  VOTING_CLOSE_TIMELINE,
  VOTING_OPEN_COUNTDOWN,
  VOTING_OPEN_DATE,
  VOTING_OPEN_KEY_DATE,
  VOTING_OPEN_TIMELINE,
  AWARDS_DAY,
  AWARDS_DAY_MONTH,
  AWARDS_WEEKDAY_SHORT,
  HALL_OF_FAME_REVEAL,
  HALL_OF_FAME_REVEAL_TEXT,
} from "../shared/dates";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** EAT is UTC+3 with no daylight saving, so a fixed offset is correct here. */
const EAT_OFFSET_MS = 3 * 60 * MINUTE;

/** The wall-clock hour/minute a timestamp reads as in Nairobi. */
function eatClock(ms: number): { hour: number; minute: number } {
  const d = new Date(ms + EAT_OFFSET_MS);
  return { hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

test("the public close is midnight EAT at the end of 8 December", () => {
  const { hour, minute } = eatClock(VOTING_PUBLIC_END);
  assert.equal(hour, 0, "the announced close must read as midnight in Nairobi");
  assert.equal(minute, 0);
  assert.equal(
    VOTING_PUBLIC_END,
    Date.parse("2026-12-09T00:00:00+03:00"),
    "8 Dec at midnight is 00:00 on 9 Dec, not 00:00 on the 8th",
  );
});

test("the awards-day labels read from the awards date, not a typed date", () => {
  assert.equal(AWARDS_WEEKDAY_SHORT, "Sat", "12 December 2026 is a Saturday in Nairobi");
  assert.equal(AWARDS_DAY_MONTH, "12 Dec", "the short card label is the awards day and month");
});

test("the Hall of Fame reveals at 4:00 PM EAT on awards day", () => {
  const { hour, minute } = eatClock(HALL_OF_FAME_REVEAL);
  assert.equal(hour, 16, "the reveal is 4:00 PM in Nairobi");
  assert.equal(minute, 0);
  assert.equal(HALL_OF_FAME_REVEAL - AWARDS_DAY, 16 * 60 * MINUTE, "the reveal is on awards day, 16 hours in");
  assert.match(HALL_OF_FAME_REVEAL_TEXT, /\(4:00 PM EAT\)$/, "the public label must show the reveal time");
});

test("the enforced close is exactly 15 minutes after the public close", () => {
  const { hour, minute } = eatClock(VOTING_END);
  assert.equal(hour, 0, "the enforced close must be a midnight hour in Nairobi");
  assert.equal(minute, 15, "the buffer is 15 minutes, so the guard shuts at 00:15");
  assert.equal(
    VOTING_END - VOTING_PUBLIC_END,
    15 * MINUTE,
    "the management buffer is 15 minutes; changing it changes what fans are told",
  );
});

test("the voting window opens before it closes and lasts whole days", () => {
  assert.ok(VOTING_START < VOTING_PUBLIC_END, "voting must open before it closes");
  assert.equal(
    (VOTING_PUBLIC_END - VOTING_START) % DAY,
    0,
    "the window should be a whole number of days",
  );
  const days = (VOTING_PUBLIC_END - VOTING_START) / DAY;
  // Announced as 25 October -> midnight, so 44 days after the two-day extension.
  assert.ok(days > 0 && days <= 60, `unexpected window length: ${days} days`);
});

test("the switch to the awards date leaves room after voting closes", () => {
  const awardsNight = new Date(AWARDS_DATE).getTime();
  assert.ok(Number.isFinite(awardsNight), `AWARDS_DATE is not a date: "${AWARDS_DATE}"`);
  assert.ok(
    awardsNight > VOTING_END,
    "the awards date must fall after voting closes, or the countdown reads backwards",
  );
});

test("the enforced 00:15 buffer never appears in public copy", () => {
  for (const text of [VOTING_CLOSE_TEXT, VOTING_OPEN_TEXT]) {
    assert.doesNotMatch(text, /00:15|12:15/, `"${text}" exposes the private close buffer`);
  }
  // The public close is announced as midnight, so the copy must say so.
  assert.match(VOTING_CLOSE_TEXT, /Midnight/i);
  assert.doesNotMatch(VOTING_CLOSE_TEXT, /00:15/, "close copy must not leak the buffer");
});

/**
 * Every surface that names a date — the countdown header, its timeline, the
 * footer key dates and the home share copy — renders one of these labels. They
 * are derived from the timestamps, so this pins the wording fans actually read
 * and fails if a schedule move ever changes it by accident.
 */
test("the labels the site renders keep the announced wording", () => {
  assert.equal(VOTING_OPEN_DATE, "25th October 2026");
  assert.equal(VOTING_CLOSE_DATE, "8th December 2026");
  assert.equal(VOTING_OPEN_COUNTDOWN, "25th October 2026 · 12:00 AM (Midnight) EAT");
  assert.equal(VOTING_CLOSE_COUNTDOWN, "8th December 2026 · 12:00 AM (Midnight) EAT");
  assert.equal(VOTING_OPEN_KEY_DATE, "25th October 2026 · Midnight EAT");
  assert.equal(VOTING_CLOSE_KEY_DATE, "8th December 2026 · Midnight EAT");
  assert.equal(VOTING_OPEN_TIMELINE, "25 Oct · Midnight");
  assert.equal(VOTING_CLOSE_TIMELINE, "8 Dec · Midnight");
  assert.equal(AWARDS_DATE, "12 December 2026");
  assert.equal(AWARDS_DATE_SHORT, "12 Dec 2026");
  // The gala is a daytime event: 2:00 PM, not the old 4:00 PM door time.
  assert.equal(AWARDS_START_TIME, "2:00 PM");
  assert.equal(AWARDS_DATE_TIME, "12 December 2026 · 2:00 PM");

  for (const label of [
    VOTING_OPEN_DATE,
    VOTING_CLOSE_DATE,
    VOTING_OPEN_COUNTDOWN,
    VOTING_CLOSE_COUNTDOWN,
    VOTING_OPEN_KEY_DATE,
    VOTING_CLOSE_KEY_DATE,
    VOTING_OPEN_TIMELINE,
    VOTING_CLOSE_TIMELINE,
  ]) {
    assert.doesNotMatch(label, /00:15/, `"${label}" exposes the private close buffer`);
  }
});

test("the close labels follow VOTING_PUBLIC_END instead of being retyped", () => {
  // The announced day is the last day the public midnight ends: move the close
  // by a day and every close label must move with it.
  const announced = new Date(VOTING_PUBLIC_END - 1 + EAT_OFFSET_MS);
  const day = announced.getUTCDate();
  assert.ok(
    VOTING_CLOSE_DATE.startsWith(`${day}th`) || VOTING_CLOSE_DATE.startsWith(`${day}st`) ||
      VOTING_CLOSE_DATE.startsWith(`${day}nd`) || VOTING_CLOSE_DATE.startsWith(`${day}rd`),
    `close label "${VOTING_CLOSE_DATE}" does not name day ${day} from VOTING_PUBLIC_END`,
  );
  assert.ok(VOTING_CLOSE_TIMELINE.startsWith(String(day)), "timeline short date must follow the close");
  assert.ok(VOTING_CLOSE_KEY_DATE.startsWith(String(day)), "footer key date must follow the close");
});
