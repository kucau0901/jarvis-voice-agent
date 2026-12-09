// A Facebook comment's time from its tooltip's words (lib/facebook-comment-time.ts), and whether that time may be
// replied to. Words and zones here are made up for the test; nothing reaches Facebook, a browser or a network.
//
//   node test/facebook-comment-time.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { importsOf } from "./imports.ts";
import { FRESH_MS, MAX_AGE_MS } from "../src/worker/lib/facebook-autoreply.ts";
import { SOURCE_CONTRACTS } from "../src/worker/lib/facebook-source.ts";
import { EXACT_CONTRACTS } from "../src/worker/lib/facebook-exact-sender.ts";
import { COMMENT_TIME_REASONS, COMMENT_TIME_ZONE, TIME_INELIGIBLE, commentTimeOf, readTooltipWords, timeIneligible, type CommentTime } from "../src/worker/lib/facebook-comment-time.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown): void {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${got === undefined ? "" : ` ${JSON.stringify(got).slice(0, 500)}`}`);
  }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const M = 60_000;
/** The interval for a minute that starts at `t` (UTC ms): a minute before it, to its last millisecond. */
const span = (t: number): CommentTime => ({ earliest: t - M, latest: t + M - 1 });
const refused = (r: unknown): string | null => (r && typeof r === "object" && "refused" in r ? String((r as { refused: unknown }).refused) : null);

console.log("production stays off");
check("no verified zone", COMMENT_TIME_ZONE === null);
check("with it, a well-shaped tooltip is refused time-zone-unverified", refused(commentTimeOf(["Tuesday 8 December 2026 at 14:05"], COMMENT_TIME_ZONE)) === "time-zone-unverified");
check("the source's commentTime contract is still null", SOURCE_CONTRACTS.commentTime === null);
check("the source's ownership contract is still null", SOURCE_CONTRACTS.postOwner === null);
check("the exact sender's contracts are still null", EXACT_CONTRACTS === null);

console.log("one tooltip, its shape exactly");
const TOKYO = "Asia/Tokyo";
check("a weekday, day, month, year and 24-hour time", same(commentTimeOf(["Tuesday 8 December 2026 at 14:05"], TOKYO), span(Date.UTC(2026, 11, 8, 5, 5))));
check("an hour of one digit", same(commentTimeOf(["Tuesday 8 December 2026 at 9:05"], TOKYO), span(Date.UTC(2026, 11, 8, 0, 5))));
check("the same hour with its zero", same(commentTimeOf(["Tuesday 8 December 2026 at 09:05"], TOKYO), span(Date.UTC(2026, 11, 8, 0, 5))));
check("midnight", same(commentTimeOf(["Tuesday 8 December 2026 at 00:00"], TOKYO), span(Date.UTC(2026, 11, 7, 15, 0))));
check("the last minute of the day", same(commentTimeOf(["Tuesday 8 December 2026 at 23:59"], TOKYO), span(Date.UTC(2026, 11, 8, 14, 59))));
check("a leap day", same(commentTimeOf(["Tuesday 29 February 2028 at 12:00"], TOKYO), span(Date.UTC(2028, 1, 29, 3, 0))));
check("the interval is two minutes less a millisecond, never a point", (() => {
  const r = commentTimeOf(["Tuesday 8 December 2026 at 14:05"], TOKYO);
  return !("refused" in r) && r.latest - r.earliest === 2 * M - 1;
})());

const shapes: [string, string][] = [
  ["seconds", "Tuesday 8 December 2026 at 14:05:30"],
  ["a zone name", "Tuesday 8 December 2026 at 14:05 GMT+9"],
  ["a zone abbreviation", "Tuesday 8 December 2026 at 14:05 JST"],
  ["a 12-hour clock", "Tuesday 8 December 2026 at 2:05 PM"],
  ["hour 24", "Wednesday 9 December 2026 at 24:00"],
  ["minute 60", "Tuesday 8 December 2026 at 14:60"],
  ["a one-digit minute", "Tuesday 8 December 2026 at 14:5"],
  ["a short weekday", "Tue 8 December 2026 at 14:05"],
  ["a short month", "Tuesday 8 Dec 2026 at 14:05"],
  ["a lower-case weekday", "tuesday 8 December 2026 at 14:05"],
  ["a day with a leading zero", "Tuesday 08 December 2026 at 14:05"],
  ["day 32", "Tuesday 32 December 2026 at 14:05"],
  ["month first", "Tuesday December 8 2026 at 14:05"],
  ["a comma", "Tuesday, 8 December 2026 at 14:05"],
  ["a two-digit year", "Tuesday 8 December 26 at 14:05"],
  ["a five-digit year", "Tuesday 8 December 20260 at 14:05"],
  ["no year", "Tuesday 8 December at 14:05"],
  ["no time", "Tuesday 8 December 2026"],
  ["a relative time", "2 minutes ago"],
  ["another language", "Selasa 8 Disember 2026 pukul 14:05"],
  ["a leading space", " Tuesday 8 December 2026 at 14:05"],
  ["a trailing space", "Tuesday 8 December 2026 at 14:05 "],
  ["a trailing line break", "Tuesday 8 December 2026 at 14:05\n"],
  ["two spaces", "Tuesday  8 December 2026 at 14:05"],
  ["a no-break space", "Tuesday 8 December 2026 at 14:05"],
  ["a narrow no-break space", "Tuesday 8 December 2026 at 14:05"],
  ["full-width digits", "Tuesday ８ December 2026 at 14:05"],
  ["empty", ""],
];
for (const [what, words] of shapes) check(`refused: ${what}`, refused(commentTimeOf([words], TOKYO)) === "shape", commentTimeOf([words], TOKYO));
check("refused: far too long", readTooltipWords(`Tuesday 8 December 2026 at 14:05${" ".repeat(100)}`) === "shape");

console.log("dates that do not exist, and weekdays that are not theirs");
check("30 February", refused(commentTimeOf(["Monday 30 February 2026 at 12:00"], TOKYO)) === "impossible-date");
check("29 February in a common year", refused(commentTimeOf(["Sunday 29 February 2027 at 12:00"], TOKYO)) === "impossible-date");
check("31 April", refused(commentTimeOf(["Friday 31 April 2026 at 12:00"], TOKYO)) === "impossible-date");
check("a year before Facebook", refused(commentTimeOf(["Monday 1 December 2003 at 12:00"], TOKYO)) === "impossible-date");
check("Monday 8 December 2026 (a Tuesday)", refused(commentTimeOf(["Monday 8 December 2026 at 14:05"], TOKYO)) === "weekday-mismatch");
check("Wednesday 29 February 2028 (a Tuesday)", refused(commentTimeOf(["Wednesday 29 February 2028 at 12:00"], TOKYO)) === "weekday-mismatch");

console.log("exactly one tooltip");
check("none", refused(commentTimeOf([], TOKYO)) === "no-tooltip");
check("two alike", refused(commentTimeOf(["Tuesday 8 December 2026 at 14:05", "Tuesday 8 December 2026 at 14:05"], TOKYO)) === "many-tooltips");
check("two different", refused(commentTimeOf(["Tuesday 8 December 2026 at 14:05", "Like"], TOKYO)) === "many-tooltips");
check("not a list", refused(commentTimeOf("Tuesday 8 December 2026 at 14:05", TOKYO)) === "unreadable");
check("a list holding a non-string", refused(commentTimeOf([null], TOKYO)) === "unreadable");
check("null", refused(commentTimeOf(null, TOKYO)) === "unreadable");

console.log("the zone: given, a real IANA name, never a default");
for (const z of ["", "+09:00", "UTC+9", "JST", "EST", "GMT", "Japan", "utc", "Not/A_Zone", "Asia/Tokyo ", " Asia/Tokyo", "Asia/../Tokyo", "x".repeat(65)])
  check(`refused zone ${JSON.stringify(z.slice(0, 20))}`, refused(commentTimeOf(["Tuesday 8 December 2026 at 14:05"], z)) === "time-zone-invalid", commentTimeOf(["Tuesday 8 December 2026 at 14:05"], z));
check("the zone is checked before the words", refused(commentTimeOf([], null)) === "time-zone-unverified" && refused(commentTimeOf([], "+09:00")) === "time-zone-invalid");
check("UTC when given as the verified zone", same(commentTimeOf(["Tuesday 8 December 2026 at 14:05"], "UTC"), span(Date.UTC(2026, 11, 8, 14, 5))));
check("the runtime's own zone changes nothing", (() => {
  const before = commentTimeOf(["Tuesday 8 December 2026 at 14:05"], TOKYO);
  const was = process.env.TZ;
  process.env.TZ = "Pacific/Kiritimati";
  const after = commentTimeOf(["Tuesday 8 December 2026 at 14:05"], TOKYO);
  if (was === undefined) delete process.env.TZ;
  else process.env.TZ = was;
  return same(before, after) && same(before, span(Date.UTC(2026, 11, 8, 5, 5)));
})());

console.log("daylight saving: a skipped or repeated minute is refused");
const NY = "America/New_York";
check("New York, 8 March 2026 02:30 (skipped)", refused(commentTimeOf(["Sunday 8 March 2026 at 2:30"], NY)) === "nonexistent-local-time");
check("New York, 8 March 2026 02:00 (skipped)", refused(commentTimeOf(["Sunday 8 March 2026 at 02:00"], NY)) === "nonexistent-local-time");
check("New York, 8 March 2026 01:59 (before: EST)", same(commentTimeOf(["Sunday 8 March 2026 at 01:59"], NY), span(Date.UTC(2026, 2, 8, 6, 59))));
check("New York, 8 March 2026 03:00 (after: EDT)", same(commentTimeOf(["Sunday 8 March 2026 at 03:00"], NY), span(Date.UTC(2026, 2, 8, 7, 0))));
check("New York, 1 November 2026 01:30 (twice)", refused(commentTimeOf(["Sunday 1 November 2026 at 01:30"], NY)) === "ambiguous-local-time");
check("New York, 1 November 2026 01:00 (twice)", refused(commentTimeOf(["Sunday 1 November 2026 at 01:00"], NY)) === "ambiguous-local-time");
check("New York, 1 November 2026 00:59 (once: EDT)", same(commentTimeOf(["Sunday 1 November 2026 at 00:59"], NY), span(Date.UTC(2026, 10, 1, 4, 59))));
check("New York, 1 November 2026 02:00 (once: EST)", same(commentTimeOf(["Sunday 1 November 2026 at 02:00"], NY), span(Date.UTC(2026, 10, 1, 7, 0))));
check("London, 29 March 2026 01:30 (skipped)", refused(commentTimeOf(["Sunday 29 March 2026 at 01:30"], "Europe/London")) === "nonexistent-local-time");
check("London, 25 October 2026 01:30 (twice)", refused(commentTimeOf(["Sunday 25 October 2026 at 01:30"], "Europe/London")) === "ambiguous-local-time");
check("Lord Howe's half-hour change, 5 April 2026 01:45 (twice)", refused(commentTimeOf(["Sunday 5 April 2026 at 01:45"], "Australia/Lord_Howe")) === "ambiguous-local-time");
check("Lord Howe, 5 April 2026 01:15 (once, +11)", same(commentTimeOf(["Sunday 5 April 2026 at 01:15"], "Australia/Lord_Howe"), span(Date.UTC(2026, 3, 4, 14, 15))));

console.log("eligibility: the earliest it can have been made is after the cutoff");
const shown = Date.UTC(2026, 11, 8, 5, 5);
const t = span(shown);
const read = shown + 30_000;
check("earliest one millisecond after the cutoff: eligible", timeIneligible(t, t.earliest - 1, read, read) === null);
check("earliest at the cutoff: not after it", timeIneligible(t, t.earliest, read, read) === "not-after-cutoff");
check("the minute shown begins after the cutoff, but less than a minute: not after it", timeIneligible(t, shown - 30_000, read, read) === "not-after-cutoff");
check("the cutoff inside the minute shown: not after it", timeIneligible(t, shown + 10_000, read, read) === "not-after-cutoff");
check("the cutoff a full minute before the minute shown: eligible", timeIneligible(t, shown - M - 1, read, read) === null);
check("read during the minute shown: eligible", timeIneligible(t, 0, shown + 1, shown + 1) === null);
check("read before even the earliest: impossible", timeIneligible(t, 0, t.earliest - 1, t.earliest - 1) === "after-observation");
check("read in the future", timeIneligible(t, 0, read, read - 1) === "read-in-future");
check("read just within the freshness window", timeIneligible(t, 0, read, read + FRESH_MS) === null);
check("read too long ago", timeIneligible(t, 0, read, read + FRESH_MS + 1) === "read-too-long-ago");
check("too old: judged from the earliest", timeIneligible(t, 0, t.earliest + MAX_AGE_MS, t.earliest + MAX_AGE_MS + 1) === "too-old");
check("just young enough from the earliest", timeIneligible(t, 0, t.earliest + MAX_AGE_MS, t.earliest + MAX_AGE_MS) === null);
check("a reversed interval", timeIneligible({ earliest: 10, latest: 9 }, 0, 20, 20) === "bad-time");
check("a time that is not a whole number", timeIneligible({ earliest: 1.5, latest: 9 }, 0, 20, 20) === "bad-time");
check("a cutoff that is not a time", timeIneligible(t, Number.NaN, read, read) === "bad-time");
check("every answer is one of the listed words", [timeIneligible(t, t.earliest, read, read), timeIneligible(t, 0, read, read - 1)].every((w) => w !== null && TIME_INELIGIBLE.includes(w)));
check("every refusal is one of the listed words", ["", "Monday 8 December 2026 at 14:05", "Sunday 8 March 2026 at 2:30"].every((w) => {
  const r = refused(commentTimeOf([w], w.includes("March") ? NY : TOKYO));
  return r !== null && (COMMENT_TIME_REASONS as readonly string[]).includes(r);
}));

console.log("isolation: interpretation only, wired to nothing");
const FILE = "src/worker/lib/facebook-comment-time.ts";
const self = readFileSync(new URL(`../${FILE}`, import.meta.url), "utf8");
check("it imports only the coordinator's age limits and the zone reader", same(importsOf(self).map((m) => [m.spec, m.names]), [
  ["./facebook-autoreply.ts", ["FRESH_MS", "MAX_AGE_MS"]],
  ["./routines.ts", ["localParts"]],
]), importsOf(self));
check("it reads no clock and no runtime zone", !/Date\.now|new Date\(\)|resolvedOptions|process\.env/.test(self));
const src = new URL("../src/", import.meta.url);
const users = (readdirSync(src, { recursive: true }) as string[])
  .filter((f) => /\.ts$/.test(f) && !f.endsWith("facebook-comment-time.ts"))
  .filter((f) => importsOf(readFileSync(new URL(f, src), "utf8")).some((m) => m.spec.endsWith("facebook-comment-time.ts")));
check("nothing in src imports it", users.length === 0, users);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
