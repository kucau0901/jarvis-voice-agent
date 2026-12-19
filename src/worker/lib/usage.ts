import { LIVE_PER_MINUTE, WEB_SEARCH_PER_CALL, priceOf } from "./prices.ts";

const DAY_S = 24 * 3600;

/**
 * What Jarvis costs, and how it answers: one entry per question, per job and
 * per live session, kept in the Durable Object and shown in Settings → Usage.
 *
 * Nothing was kept before: each answer's usage was sent with it and dropped,
 * so there was no way to see the month's cost, how much Home Assistant's
 * Assist saved by answering on its own, or which answers were slow.
 *
 * Plain functions of the entries, so Node can test them.
 */

export interface UsageEntry {
  at: number;
  /** "app" is Live and the API; "live" a Live session's own time; "learn" Jarvis learning by itself (lib/learning.ts). */
  surface: "app" | "voice" | "glasses" | "chat" | "routine" | "job" | "research" | "live" | "image" | "learn";
  /** The model that answered, "home-assistant", or a live session's GPT-Live model ("gpt-live-1.2"). */
  by: string;
  ok: boolean;
  ms: number;
  input: number;
  cached: number;
  written: number;
  output: number;
  searches: number;
  /** Model hops, for a question the AI answered. */
  hops?: number;
  /** A live session: how long it was open. */
  seconds?: number;
  tools: string[];
  /** The start of what was asked, to recognise it by. */
  ask: string;
  /** Whose (lib/context.ts): "owner" for the first person, else a member's id. */
  who?: string;
  /** A job that ran on both the ChatGPT plan and the key: of all the above, the key's, and its model there. */
  key?: Pick<UsageEntry, "by" | "input" | "cached" | "written" | "output" | "searches">;
}

/** Whether a model is the owner's ChatGPT plan's (lib/chatgpt-plan.ts): part of what they already pay for. */
export const onPlan = (model: string | undefined): boolean => model?.startsWith("chatgpt:") === true;

/** US dollars, or null for a model with no known price (tokens are still counted). */
export function costOf(e: UsageEntry): number | null {
  // Of what ran on both, only the key's is paid for.
  if (e.key) return costOf({ ...e, ...e.key, key: undefined });
  if (e.by === "home-assistant") return 0;
  if (onPlan(e.by)) return 0;
  if (e.seconds !== undefined) return (e.seconds / 60) * LIVE_PER_MINUTE;
  const p = priceOf(e.by);
  if (!p) return null;
  const plain = Math.max(0, e.input - e.cached - e.written);
  return (
    (plain * p.input + e.cached * p.cached + e.written * (p.write ?? p.input) + e.output * p.output) / 1e6 +
    e.searches * WEB_SEARCH_PER_CALL
  );
}

/** One day's totals: what the month is made of. */
export interface DayTotals {
  day: string;
  /** Questions answered, by the AI or the house. */
  questions: number;
  /** Of them, answered by Home Assistant's Assist, for nothing. */
  byHouse: number;
  /** Dollars, split by what spent them. */
  cost: { router: number; live: number; jobs: number };
  liveSeconds: number;
  jobs: number;
  /** Tokens from models with no known price, so the cost is known to be short. */
  unpriced: number;
  /** The same, for each person (lib/context.ts). */
  people?: Record<string, Totals>;
}

/** A day's totals, for one person or all. */
export type Totals = Omit<DayTotals, "day" | "people">;

const emptyTotals = (): Totals => ({
  questions: 0,
  byHouse: 0,
  cost: { router: 0, live: 0, jobs: 0 },
  liveSeconds: 0,
  jobs: 0,
  unpriced: 0,
});

export const emptyDay = (day: string): DayTotals => ({ day, ...emptyTotals() });

/** Add an entry to the day, and to its person's part of it. */
export function addToDay(d: DayTotals, e: UsageEntry): DayTotals {
  const who = e.who || "owner";
  const people = { ...d.people };
  people[who] = addTo(people[who] ?? emptyTotals(), e);
  return { ...addTo(d, e), day: d.day, people };
}

function addTo<T extends Totals>(d: T, e: UsageEntry): T {
  const out: T = { ...d, cost: { ...d.cost } };
  const cost = costOf(e);
  if (cost === null) out.unpriced += (e.key ?? e).input + (e.key ?? e).output;
  if (e.seconds !== undefined) {
    // A day holds 24 hours of live session at most, whatever a screen reports:
    // the route takes a screen's word for it, so a bad one cannot run the bill up.
    const seconds = Math.max(0, Math.min(e.seconds, DAY_S - out.liveSeconds));
    out.liveSeconds += seconds;
    out.cost.live += seconds === e.seconds ? (cost ?? 0) : (seconds / 60) * LIVE_PER_MINUTE;
  } else if (e.surface === "job") {
    out.jobs += 1;
    out.cost.jobs += cost ?? 0;
  } else if (e.surface === "image" || e.surface === "learn") {
    // A picture made (tools/image.ts), or Jarvis learning by itself (lib/learning.ts): what it cost, without counting a question.
    out.cost.router += cost ?? 0;
  } else {
    out.questions += 1;
    if (e.by === "home-assistant") out.byHouse += 1;
    out.cost.router += cost ?? 0;
  }
  return out;
}

/** The calendar day an entry belongs to, in the owner's time zone. */
export function dayOf(at: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

export interface UsageReport {
  month: string;
  total: DayTotals;
  today: DayTotals;
  /** The month, person by person: for the admins, whose view is everyone's. */
  byPerson?: Record<string, Totals>;
  /** Median answer time over the recent questions, ms; null with none. */
  medianMs: number | null;
  slowest: UsageEntry[];
  recent: UsageEntry[];
}

const sum = (a: Totals, b: Totals): Totals => ({
  questions: a.questions + b.questions,
  byHouse: a.byHouse + b.byHouse,
  cost: { router: a.cost.router + b.cost.router, live: a.cost.live + b.cost.live, jobs: a.cost.jobs + b.cost.jobs },
  liveSeconds: a.liveSeconds + b.liveSeconds,
  jobs: a.jobs + b.jobs,
  unpriced: a.unpriced + b.unpriced,
});

/**
 * The month's totals, today's, and what the recent questions say about speed.
 * With `person`, only theirs: what a member sees of their own use. Without,
 * everyone's, with each person's part.
 */
export function report(days: DayTotals[], recent: UsageEntry[], today: string, person?: string): UsageReport {
  if (person) {
    // A day before families counted people is all the first person's.
    const own = (d: DayTotals): DayTotals => ({
      day: d.day,
      ...(d.people ? (d.people[person] ?? emptyTotals()) : person === "owner" ? d : emptyTotals()),
    });
    return reportAll(days.map(own), recent.filter((e) => (e.who || "owner") === person), today);
  }
  const byPerson: Record<string, Totals> = {};
  for (const d of days.filter((x) => x.day.startsWith(today.slice(0, 7)))) {
    const parts = d.people ?? { owner: d };
    for (const [who, t] of Object.entries(parts)) byPerson[who] = sum(byPerson[who] ?? emptyTotals(), t);
  }
  return { ...reportAll(days, recent, today), byPerson };
}

function reportAll(days: DayTotals[], recent: UsageEntry[], today: string): UsageReport {
  const month = today.slice(0, 7);
  const total = days
    .filter((d) => d.day.startsWith(month))
    .reduce((t, d) => ({
      ...t,
      questions: t.questions + d.questions,
      byHouse: t.byHouse + d.byHouse,
      cost: { router: t.cost.router + d.cost.router, live: t.cost.live + d.cost.live, jobs: t.cost.jobs + d.cost.jobs },
      liveSeconds: t.liveSeconds + d.liveSeconds,
      jobs: t.jobs + d.jobs,
      unpriced: t.unpriced + d.unpriced,
    }), emptyDay(month));
  const questions = recent.filter((e) => e.seconds === undefined && e.surface !== "job" && e.surface !== "image" && e.surface !== "learn");
  const times = questions.map((e) => e.ms).sort((a, b) => a - b);
  const medianMs = times.length ? times[Math.floor((times.length - 1) / 2)]! : null;
  return {
    month,
    total,
    today: days.find((d) => d.day === today) ?? emptyDay(today),
    medianMs,
    slowest: [...questions].sort((a, b) => b.ms - a.ms).slice(0, 5),
    recent,
  };
}

/* ---------- the month's budget (USAGE_BUDGET) ----------------------------- */

/** The month's budget in US dollars, or null for none: whole dollars from Settings → OpenAI. */
export function budgetOf(raw: string | undefined): number | null {
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? n : null;
}

/** What a month or a day cost, in US dollars: answers, live talk and jobs. */
export const spentOf = (t: Totals): number => t.cost.router + t.cost.live + t.cost.jobs;

/** The step just passed, 80 or 100 (percent of the budget), if it is past the last one told; a jump past both says only 100. */
export function budgetStep(spent: number, budget: number, told: number): 80 | 100 | null {
  // To a hundredth of a percent: a month at exactly 80% is at 80%, whatever the float says.
  const pct = Math.round((10_000 * spent) / budget) / 100;
  const step = pct >= 100 ? 100 : pct >= 80 ? 80 : null;
  return step && step > told ? step : null;
}

/** "1 November": when a usage month ("2026-10") starts again, as Settings → Usage counts months. */
export function resetsOn(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(Date.UTC(y!, m!, 1));
}

/** What the owner is told on passing a step: advice, as nothing is stopped. */
export function budgetSays(step: 80 | 100, spent: number, budget: number, month: string): string {
  const of = `this month's $${budget} budget`;
  return step >= 100
    ? `Jarvis has reached ${of}: about $${spent.toFixed(2)} so far. Nothing is stopped; it resets on ${resetsOn(month)}.`
    : `Jarvis has used 80% of ${of}: about $${spent.toFixed(2)} so far. It resets on ${resetsOn(month)}.`;
}
