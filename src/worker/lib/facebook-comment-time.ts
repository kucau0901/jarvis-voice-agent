/**
 * When a Facebook comment was made, as the page's own tooltip says it, and
 * whether that is late enough to reply to. Interpretation only: nothing here
 * reaches a browser, a page, a clock or storage, and nothing is wired to it.
 *
 * What it reads: the words of the one visible role="tooltip" shown after the
 * canonical timestamp link of the comment's own row (its comment_id link,
 * never a reply_comment_id one) was hovered, read on their own afterwards.
 * Seen on the normal page in English, shaped exactly
 *
 *     <Weekday> <day> <Month> <yyyy> at <HH>:<MM>     "Tuesday 8 December 2026 at 14:05"
 *
 * with full English weekday and month names, a day without a leading zero,
 * a 24-hour clock, and neither seconds nor a time zone. Anything else, a
 * different space included, is refused, never cleaned up.
 *
 * What the words do not say, and is never guessed: which time zone they are
 * in, and how the page turned an instant into a minute (cut, or rounded).
 * The zone must be given, as an IANA name verified to be the one the page
 * renders in; with none (COMMENT_TIME_ZONE, null in production) every reading
 * is refused "time-zone-unverified". There is no default: not UTC, not the
 * deployment's Locale, not the runtime's own zone. For the minute, the
 * interval is widened to hold every rule: from one minute before the minute
 * shown up to its last millisecond.
 *
 * A wall time the zone skips (clocks forward) or shows twice (clocks back)
 * is refused; so is a date that does not exist, and a weekday that is not
 * that date's. A comment is eligible only when the earliest it can have been
 * made is strictly after the cutoff, and every other bound is taken the way
 * that refuses: the oldest it can be for its age, the earliest for "made
 * after it was read".
 *
 * What would let this run, and does not exist yet (see SourceContracts in
 * lib/facebook-source.ts, whose commentTime stays null):
 *   - proof of the zone the page renders tooltips in, for the acting session;
 *   - a browser call that hovers without pressing, on the tab already in front,
 *     at the row's canonical timestamp link found by its comment number, then
 *     reads the tooltips in the same tab with the address unchanged;
 *   - proof, from a cleaned fixture of the real page, that the one tooltip
 *     shown then belongs to that link (and not to another hover, or a stale
 *     one), since a tooltip sits in a layer of its own, outside the row.
 */
import { FRESH_MS, MAX_AGE_MS } from "./facebook-autoreply.ts";
import { localParts } from "./routines.ts";

/**
 * The zone the page's tooltips are in, as verified: none. Replacing this is a
 * reviewed code change with the proof beside its test. There is no flag,
 * setting or stored value that stands in for it.
 */
export const COMMENT_TIME_ZONE: string | null = null;

export const COMMENT_TIME_REASONS = [
  "time-zone-unverified",
  "time-zone-invalid",
  "unreadable",
  "no-tooltip",
  "many-tooltips",
  "shape",
  "impossible-date",
  "weekday-mismatch",
  "nonexistent-local-time",
  "ambiguous-local-time",
] as const;
export type CommentTimeReason = (typeof COMMENT_TIME_REASONS)[number];

export const TIME_INELIGIBLE = ["bad-time", "after-observation", "read-in-future", "read-too-long-ago", "not-after-cutoff", "too-old"] as const;
export type TimeIneligible = (typeof TIME_INELIGIBLE)[number];

/** When the comment can have been made, ms since the epoch, both ends included. */
export interface CommentTime {
  earliest: number;
  latest: number;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const SHAPE = new RegExp(`^(${WEEKDAYS.join("|")}) ([1-9]|[12][0-9]|3[01]) (${MONTHS.join("|")}) ([0-9]{4}) at ([01]?[0-9]|2[0-3]):([0-5][0-9])$`);
/** The longest tooltip read. */
const TOOLTIP_MAX = 64;
/** Facebook did not exist before this year: an earlier one is not a comment's. */
const FIRST_YEAR = 2004;
const MINUTE = 60_000;
const DAY = 86_400_000;

/**
 * An IANA zone name the runtime knows, or null: exactly "UTC", or a
 * region-qualified name ("Asia/Tokyo"). Offsets ("+08:00") are not names, and
 * unqualified legacy names ("JST", "EST", "Japan") are refused even where the
 * runtime accepts them as aliases: they are never read as a guess at a region.
 */
function zoneOf(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 64) return null;
  if (v !== "UTC" && !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+$/.test(v)) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return v;
  } catch {
    return null;
  }
}

interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
}

/** The tooltip's words as a wall time: its shape exactly, a real date, and that date's weekday. */
export function readTooltipWords(text: unknown): Wall | CommentTimeReason {
  if (typeof text !== "string" || text.length > TOOLTIP_MAX) return "shape";
  const m = SHAPE.exec(text);
  if (!m) return "shape";
  const [, wd, day, month, year, hour, minute] = m;
  const w: Wall = { y: Number(year), mo: MONTHS.indexOf(month as (typeof MONTHS)[number]) + 1, d: Number(day), h: Number(hour), mi: Number(minute) };
  if (w.y < FIRST_YEAR) return "impossible-date";
  const date = new Date(Date.UTC(w.y, w.mo - 1, w.d));
  if (date.getUTCFullYear() !== w.y || date.getUTCMonth() !== w.mo - 1 || date.getUTCDate() !== w.d) return "impossible-date";
  if (WEEKDAYS[date.getUTCDay()] !== wd) return "weekday-mismatch";
  return w;
}

const shows = (t: number, w: Wall, zone: string): boolean => {
  const p = localParts(t, zone);
  return p.y === w.y && p.mo === w.mo && p.d === w.d && p.h === w.h && p.mi === w.mi;
};

/**
 * Every instant at which `zone`'s clock first shows wall minute `w`. The
 * offsets tried are those in force two days either side, which holds every
 * change a zone makes near it.
 */
function startsOf(w: Wall, zone: string): number[] {
  const wall = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);
  const offsets = new Set<number>();
  for (let k = -2; k <= 2; k++) {
    const at = wall + k * DAY;
    const p = localParts(at, zone);
    offsets.add(Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - at);
  }
  const hits = new Set<number>();
  for (const o of offsets) {
    const t = wall - o;
    if (shows(t, w, zone) && shows(t + MINUTE - 1, w, zone)) hits.add(t);
  }
  return [...hits];
}

/**
 * The tooltips read after the hover, as the comment's time: exactly one, in
 * the verified zone, unambiguous. `zone` is COMMENT_TIME_ZONE in production.
 */
export function commentTimeOf(tooltips: unknown, zone: string | null): CommentTime | { refused: CommentTimeReason } {
  if (zone === null) return { refused: "time-zone-unverified" };
  const z = zoneOf(zone);
  if (z === null) return { refused: "time-zone-invalid" };
  if (!Array.isArray(tooltips) || !tooltips.every((t) => typeof t === "string")) return { refused: "unreadable" };
  if (tooltips.length === 0) return { refused: "no-tooltip" };
  if (tooltips.length > 1) return { refused: "many-tooltips" };
  const w = readTooltipWords(tooltips[0]);
  if (typeof w === "string") return { refused: w };
  const starts = startsOf(w, z);
  if (starts.length === 0) return { refused: "nonexistent-local-time" };
  if (starts.length > 1) return { refused: "ambiguous-local-time" };
  const t = starts[0]!;
  // Cut, rounded or raised to the minute: the instant is within a minute before the minute shown, up to its end.
  return { earliest: t - MINUTE, latest: t + MINUTE - 1 };
}

const isTime = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/**
 * Why a comment of this time is not one to reply to now, or null if it is.
 * The same gates as the coordinator's ineligible() (lib/facebook-autoreply.ts),
 * each against the bound that refuses: eligible only when `earliest` is
 * strictly after `since`.
 */
export function timeIneligible(t: CommentTime, since: number, observedAt: number, now: number): TimeIneligible | null {
  if (!isTime(t.earliest) || !isTime(t.latest) || t.latest < t.earliest || !isTime(since) || !isTime(observedAt) || !isTime(now)) return "bad-time";
  if (t.earliest > observedAt) return "after-observation";
  if (observedAt > now) return "read-in-future";
  if (now - observedAt > FRESH_MS) return "read-too-long-ago";
  if (t.earliest <= since) return "not-after-cutoff";
  if (now - t.earliest > MAX_AGE_MS) return "too-old";
  return null;
}
