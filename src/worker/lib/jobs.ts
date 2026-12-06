import type { Storage } from "./state-host.ts";
import type { Grant } from "./scopes.ts";
import { sourcesOf } from "./links.ts";
import { emptied, parseTablePlan, tableOf, tableResult } from "./research-table.ts";
import { makeAlert, type Alert, type Delivery } from "./alerts.ts";
import { personOfWho } from "./context.ts";
import { tidy } from "./quote.ts";
import { costOf, onPlan, type UsageEntry } from "./usage.ts";
import { clearChain } from "./job-chain.ts";
import { outOf, type Limits } from "./job-guards.ts";
import { ASK_MS, MAX_ASKED, MAX_TOLD, changeCard, doneLines, numbered, openLines, openQuestions, unanswered, type Asked, type JobCard, type Said, type Todo, type Told } from "./job-tools.ts";
import { secretShaped } from "./memory-guard.ts";
import { flagLines, flagsOf, type Flags } from "./job-results.ts";
import { withFile, withRan, type JobFile, type Ran } from "./workshop.ts";
import type { CheckOutcome, Claim } from "./verify.ts";
import { buildIdOf, jobOfBuild, macOpen, macUntil, macWaits, MAX_ROUNDS, MAX_SAID, type MacWait, type RoundEnd } from "./mac-build.ts";
import type { BuildRequest } from "./computer.ts";
import { handOffJobId, validHandOffKey, type HandOffKey } from "./handoff.ts";
import { HELPERS_MS, MAX_HELPERS, STOPPED, helperId, helperOut, helpersWorking, newHelpers, reportKept, slimHelpers, withHelper, type HelperChain, type HelperRun, type HelperTask } from "./job-helpers.ts";

/**
 * Background jobs: things that take minutes, answered later.
 *
 * Every other answer has to finish while a screen waits — Cloudflare ends the
 * work about thirty seconds after the reply, and the router gets six steps.
 * "Research the best dashcams under RM800 and send me a comparison" needs
 * dozens of steps; a question to Hermes takes one to four minutes and was
 * lost if the car's tab closed. A job is started, answered at once ("on
 * it"), and run from the Durable Object's alarm; the result arrives as an
 * alert (lib/alerts.ts) and waits in the Jobs panel.
 *
 * Two engines:
 *   jarvis  the router, run in OpenAI's background mode: each step runs on
 *           OpenAI's side, and between steps the object runs whatever tools
 *           it asked for. Many steps, many minutes, no screen needed.
 *   hermes  one question to the user's Hermes agent, however long it takes;
 *           with it, when they ask, one of their finished research reports
 *           (`from`), quoted as reference (routes/jobs.ts). Never on its own.
 *
 * A job READS but does not ACT on its own (routes/jobs.ts picks its tools):
 * nobody is watching it, and it reads things written by others — web pages,
 * mail — so nothing it has can send, delete, unlock or switch anything. Its
 * tools that act are held copies (lib/proposals.ts held()): a call files a
 * proposal for the person's tap, or runs once for a reversible kind they let
 * jobs do without asking. Its mail is only drafted, and sending it proposed
 * (lib/mail-draft.ts).
 *
 * Kept free of runtime imports beyond the alert helpers, so Node tests it.
 */

/**
 * "research": a job asked for as research in depth. OpenAI's deep-research
 * models were shut down on 23 July 2026, so it is Jarvis's own job loop with a
 * stronger model (RESEARCH_MODEL, GPT-6 Sol by default) thinking hard, more
 * steps and more time, told to write a report; its sources come from the web
 * search's own citations (withSources). Before anyone is told, the report is
 * checked against those sources in one more turn (RESEARCH_CHECK), and if the
 * check does not finish, the report goes out as written. Capped per month:
 * each costs one to two dollars.
 *
 * Research as a team (`team`, asked for in so many words): one job whose
 * TEAMS teams each research the brief from an angle planned for it, in chains
 * of their own, sharing findings as they go; one call merges their reports,
 * and the merged report is checked like any other (lib/research-team.ts).
 */
export type JobEngine = "jarvis" | "hermes" | "research";

/**
 * What a job may look at, settled when it is started: its person's own things
 * (mail, calendar, memory, the house, the car), or the web. Never both: what is
 * looked up on the web leaves by the words of the search, and a page or a mail
 * it reads may ask for exactly that. Research is the web's.
 */
export type Reach = "private" | "web";
export const reachOf = (j: Pick<Job, "engine" | "reach">): Reach => (j.engine === "research" ? "web" : (j.reach ?? "private"));
type JobStatus = "running" | "done" | "failed" | "cancelled";

export interface Job {
  id: string;
  title: string;
  /** The brief, complete on its own: the job never sees the conversation. */
  task: string;
  engine: JobEngine;
  status: JobStatus;
  /** "owner", a device id, or "voice". */
  createdBy: string;
  grants: Grant[];
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  /** When the alarm should next look at it. */
  nextAt?: number;
  /** jarvis: the background response now running at OpenAI. */
  responseId?: string;
  steps: number;
  /** Tries of a hermes question: a retry after an interruption, never a loop. */
  attempts: number;
  /** One or two sentences, said aloud when it is done. */
  summary?: string;
  /** The whole result. */
  result?: string;
  /** What it could not do, and what it took for granted (lib/job-results.ts): said before the result. */
  missing?: string[];
  assumed?: string[];
  error?: string;
  deliveredBy?: string | null;
  /** Tokens over every step, and which of them the key paid for, for Settings → Usage. */
  usage?: JobUsage;
  /**
   * research: the report as written, the pages it cited, and the response that
   * wrote it, kept while it is checked (RESEARCH_CHECK): delivered if the check
   * does not finish. Gone once the job is.
   */
  draft?: { text: string; cited: Cited[]; responseId: string };
  /** research as a team: its teams, their angles and what they shared. Absent on every other job. */
  team?: TeamRun;
  /** hermes: the creator's own finished research job it hands over, read when Hermes is asked. */
  from?: string;
  /**
   * research into a table (lib/research-table.ts): a team that fills rows. Its
   * columns once planned, and how many rows it came back with; the rows are
   * kept apart (jobtable:<id>), to download.
   */
  table?: { columns?: string[]; rows?: number };
  /** An ordinary job's: its person's own things, or the web (reachOf). */
  reach?: Reach;
  /** An ordinary job's: for hard work, research's stronger model, thinking hard; or one that makes files, in the workshop (lib/workshop.ts). */
  mode?: "thorough" | "files";
  /**
   * Started by Jarvis itself, from a question out of hops, with a brief a model wrote (lib/router.ts handOff): it only
   * reads, with heldTool's, whatever its grants say. Nothing proposed, nothing done by itself, no standing permission used.
   */
  held?: true;
  /** The routine that started it (lib/routines.ts), and the dollars of the API key it may use, where that is less than any job's. */
  routine?: { id: string; name: string };
  cap?: number;
  /** One that makes files, to build something (lib/build-tools.ts): on the web, with nothing of its person's. */
  build?: true;
  /** That one's, on a repository its person named or chose as it was started: its files, and so no search of the web. */
  repo?: string;
  /** That one's coding handed to Claude Code on its person's Mac, as they asked in their own words (lib/mac-build.ts); the hand-off it waits on, or made last; how many it has made. */
  coder?: "claude_code";
  mac?: MacWait;
  macs?: number;
  /** The specialty its person named for it (lib/job-specialties.ts): given whole from the start, and named on its card. */
  using?: { id: string; name: string };
  /** The project of its person's it is in (lib/job-project.ts). */
  project?: { id: string; name: string };
  /** On the web, what of it the job may have: as it was when it was looked through (tools/jobs.ts), and nothing added since. */
  pinned?: { rules: string[]; files: number[] };
  /** Started with helpers (lib/job-helpers.ts): none until it gives its work out, then each one's chain. */
  help?: HelperRun;
  /** What it made for its person, to download; and what it ran, newest last. */
  files?: JobFile[];
  ran?: Ran[];
  /** What its answer said one of them holds (its CHECK line), and what code found in it as it ended (lib/verify.ts): `file` is the one read, or the name it gave where none was. */
  verified?: { claim: Claim; outcome: CheckOutcome["outcome"]; why: string; facts?: { rows: number; total?: number }; file: string; at: number };
  /** Waiting for the owner's ChatGPT plan, at its limit: since when, and until when (lib/openai-auth.ts PlanParked). */
  parked?: { since: number; until: number };
  /** How long it has waited so, which its time limit does not count. */
  waited?: number;
  /** Moved to the API key by its person's tap, rather than wait. */
  onKey?: true;
  /** Out of its budget (lib/job-guards.ts outOf): of what, and whether it has been told to write what it has. */
  cut?: { why: string; sent?: true };
  /** Going round in a circle (lib/job-guards.ts runGuarded). */
  stuck?: true;
  /** What it set out to do, and its checklist (lib/job-tools.ts). */
  card?: JobCard;
  todo?: Todo[];
  /** The step a line was last ticked at. */
  ticked?: number;
  /** The tools its step is running now; none, and it is thinking. */
  doing?: string[];
  /** What its person told it while it worked. */
  told?: Told[];
  /** What it asked them; and, with nothing left to do until they answer, since when it waits. */
  asked?: Asked[];
  waits?: { since: number };
  /** The step it waits on, or waited on last: its tokens are counted already. */
  counted?: string;
  /** Asked once already to finish its checklist. */
  nudged?: true;
  /** Gone on in a new conversation, how often; and asked now for its notes, to (lib/job-checkpoint.ts). */
  fresh?: { n: number; noting?: true };
}

/**
 * What an answer is missing and assumes: its own words, and its checklist's, its questions' and its card's where it
 * gave none. A line or a question left open is missing whatever it said.
 */
function flagged(j: Job, f: Flags): Flags {
  const open = openLines(j.todo).map((t) => t.text);
  const dropped = (j.todo ?? []).flatMap((t) => (t.state === "dropped" ? [`${t.text}${t.why ? `: ${t.why}` : ""}`] : []));
  const answer = (q: Asked) => `Your answer to: ${q.text}`;
  const over = (j.asked ?? []).filter((q) => q.over).map(answer);
  const none = j.mode === "files" && !j.files?.length ? ["No file was made."] : [];
  return { missing: [...none, ...(f.missing.length ? f.missing : [...dropped, ...over]), ...open, ...openQuestions(j.asked).map(answer)], assumed: f.assumed.length ? f.assumed : (j.card?.assumptions ?? []) };
}

/** What is kept while a step runs (note), not by whoever is looking at the job: never saved over by a record read before it. */
const live = ({ card, todo, ticked, told, asked, files, ran, mac }: Job): Partial<Job> => ({
  ...(card ? { card } : {}),
  ...(todo ? { todo } : {}),
  ...(ticked !== undefined ? { ticked } : {}),
  ...(told ? { told } : {}),
  ...(asked ? { asked } : {}),
  ...(files ? { files } : {}),
  ...(ran ? { ran } : {}),
  ...(mac ? { mac } : {}),
});

/** A page the web search cited: what a report's Sources list is made of. */
export type Cited = { url: string; title?: string };

/** What one team of a research team looks into: planned for the question, or one of TEAM_ANGLES. */
export type TeamAngle = { name: string; brief: string };

/** One team of a research team, or a job's helper (lib/job-helpers.ts): its own chain of background responses, from its own angle. */
export interface TeamChain {
  state: "working" | "reported" | "stopped";
  /** Its response running at OpenAI, while working. */
  responseId?: string;
  /** When that response started: the wait between looks grows from here. */
  updatedAt: number;
  /** When to look again, while working. */
  nextAt?: number;
  /** Responses in its chain; past TEAM_MAX_STEPS it is stopped. */
  steps: number;
  /** Looks at OpenAI in a row that threw; the third stops it. */
  fails: number;
  /** How much of the board it has been told. */
  seen: number;
  /** What it wrote, and the pages it cited: kept until the merge has them. */
  report?: string;
  cited?: Cited[];
  /** Why it stopped without a report. */
  why?: string;
}

/**
 * Research as a team: the angles once planned (absent while planning), a chain
 * for each, and the board of what the teams shared (share_findings).
 */
export interface TeamRun {
  angles?: TeamAngle[];
  chains: TeamChain[];
  board: { team: number; text: string }[];
  /** While planning: looks at the plan that threw. At the second, the fixed angles are used. */
  planFails?: number;
}

export interface JobUsage {
  input: number;
  cached: number;
  output: number;
  /** Prompt-cache writes, charged above plain input. */
  written?: number;
  /** Web searches, charged by the call: most of what research costs besides tokens. */
  searches?: number;
  /** The last step's: "chatgpt:" and its name, on the plan. */
  model?: string;
  /**
   * Of all that, what ran on the key, once it has run on both the plan and the key: what is paid for, at its own
   * model's price. Absent, all of it ran where `model` says, as it is taken to have in a record from before this.
   */
  key?: Omit<JobUsage, "key">;
}

function summed(a: JobUsage | undefined, b: JobUsage): Omit<JobUsage, "key"> {
  const model = b.model ?? a?.model;
  return {
    input: (a?.input ?? 0) + b.input,
    cached: (a?.cached ?? 0) + b.cached,
    output: (a?.output ?? 0) + b.output,
    written: (a?.written ?? 0) + (b.written ?? 0),
    searches: (a?.searches ?? 0) + (b.searches ?? 0),
    ...(model ? { model } : {}),
  };
}

/** A step's usage added to the job's so far, what ran on the key kept apart from what ran on the plan. */
export function addUsage(a: JobUsage | undefined, b: JobUsage): JobUsage {
  const all = summed(a, b);
  if (!a || (!a.key && onPlan(a.model) === onPlan(all.model))) return all;
  const before = a.key ?? (onPlan(a.model) ? undefined : a);
  return { ...all, key: onPlan(all.model) ? before : summed(before, b) };
}

/** A job as Settings → Usage counts it (lib/usage.ts): finished, failed or cancelled. */
export function usageEntry(j: Job, ok: boolean, now: number): UsageEntry {
  const key = j.usage?.key;
  return {
    at: j.createdAt,
    surface: "job",
    by: j.engine === "hermes" ? "hermes" : (j.usage?.model ?? "unknown"),
    ok,
    ms: now - j.createdAt,
    input: j.usage?.input ?? 0,
    cached: j.usage?.cached ?? 0,
    written: j.usage?.written ?? 0,
    output: j.usage?.output ?? 0,
    searches: j.usage?.searches ?? 0,
    tools: [],
    ask: j.title.slice(0, 80),
    who: personOfWho(j.createdBy),
    ...(key ? { key: { by: key.model ?? "unknown", input: key.input, cached: key.cached, written: key.written ?? 0, output: key.output, searches: key.searches ?? 0 } } : {}),
  };
}

/** One look at a running jarvis job, as the engine reports it. */
export type Step =
  | { kind: "wait"; usage?: Job["usage"] }
  /**
   * `shared`: what a team or a helper passed to share_findings in this hop; `saw`, how much of the board it was told from. `stuck`: it keeps asking the same thing (lib/job-guards.ts).
   * `took`: how much of what its person told it the step now has. `nudged`: it was asked to finish its checklist.
   * `untold`: one that was cut short, taken up again as it was: asked before it ran out, and so not told to write what it has.
   * `fresh`: it was asked for its notes, or has begun a new conversation with them; or has filled the last it may have.
   */
  | { kind: "continued"; responseId: string; usage?: Job["usage"]; shared?: string[]; saw?: number; stuck?: true; took?: number; nudged?: true; untold?: true; fresh?: "noting" | "begun" | "spent" }
  | { kind: "done"; text: string; cited?: Cited[]; usage?: Job["usage"] }
  /** The plan is at its limit: nothing was asked, and it goes on from here then. */
  | { kind: "parked"; until: number }
  /** It has nothing left to do until its person answers what it asked them: looked at again then, its tokens counted now. */
  | { kind: "asks"; usage?: Job["usage"] }
  /** It gives its work out to helpers, by this call of its: looked at again once they are done, its tokens counted now. */
  | { kind: "helps"; call: string; tasks: HelperTask[]; usage?: Job["usage"] }
  /** It handed its coding to Claude Code on its person's Mac, its card filed; or answered a round, or asked for its files (lib/mac-build.ts): looked at again once the Mac has done it. */
  | { kind: "mac"; wait: MacWait; usage?: Job["usage"] }
  | { kind: "failed"; error: string };

/** What a Mac says of a build of a job's (routes/computer.ts): only what its job waits on is taken (Jobs.macHeard). */
export type MacReport =
  | { state: "working" }
  | { state: "paused"; until: number }
  | { state: "said"; round: number; said: string; how: RoundEnd }
  | { state: "done"; files: string[]; left: { name: string; why: string }[]; path: string }
  | { state: "stopped" };

/** A step started: its response id, the plan to wait for, or why it could not start. */
export type Started = { responseId: string } | { parked: number } | { error: string };

/** `stop`, where a step streams here for minutes (the ChatGPT plan, Hermes): aborted when the person stops the job. */
export interface JobDeps {
  /** Start a jarvis job's first step, or that of team `team` of a research team, or of helper `team` of a job with them; its response id, or why it could not start. */
  start(job: Job, team?: number, stop?: AbortSignal, say?: (s: Said) => Promise<void>): Promise<Started>;
  /** research: start the check of a written report, continuing from `after`; its response id, or why not. */
  check(job: Job, after: string, stop?: AbortSignal): Promise<Started>;
  /** research as a team: start planning the teams' angles; its response id, or why not. */
  plan(job: Job, stop?: AbortSignal): Promise<Started>;
  /** research as a team: start merging the teams' reports into one; its response id, or why not. */
  merge(job: Job, stop?: AbortSignal): Promise<Started>;
  /** Look at the running step (team or helper `team`'s); run any tools it asked for and start the next. `say`: what it says of itself meanwhile. */
  poll(job: Job, team?: number, stop?: AbortSignal, say?: (s: Said) => Promise<void>): Promise<Step>;
  /** Stop a running step at OpenAI. Best effort. */
  cancel(job: Job): Promise<void>;
  /** Ask Hermes, waiting as long as it takes; `reference`, a research report handed over with the question. */
  hermes(job: Job, reference?: string, stop?: AbortSignal): Promise<{ ok: boolean; text: string; late?: boolean }>;
  deliver(alert: Alert): Promise<Delivery>;
  /** Research jobs allowed a month (RESEARCH_MONTHLY_LIMIT); 0 turns them off. */
  researchLimit?: number;
  /** Why research cannot run on this deployment at all, e.g. web search withheld. */
  researchBlocked?: string | null;
  /** A finished job, for Settings → Usage. */
  record?(e: UsageEntry): Promise<void>;
  /** A finished job, for the next question like it (lib/episodes.ts). */
  episode?(j: Job): Promise<void>;
  /** Tell the workshop a job that makes files, or a helper of one, is at rest (nothing of it left running) or at its end (nothing of it kept). */
  workshop?(what: "rest" | "end", id: string): Promise<void>;
  /** Tell `person`'s Mac `who` what a Claude Code session there is to do, under its build's id (lib/computer.ts start): whether it said it got it. */
  mac?(person: string, who: string, req: BuildRequest, build: string): Promise<boolean>;
  /** Read a file a job gave, as it gave it, against what its answer said of it (lib/verify.ts); null when there is no workshop to read it from. */
  verify?(job: Job, file: JobFile, claim: Claim): Promise<CheckOutcome | null>;
}

const J = "job:";
/** The running jobs that ask something, by id: looked at with every question (lib/router.ts), where listing the jobs would read every result to find none. */
const ASKS = "jobs:asks";
/** A table job's rows (Job.table), beside the job: not under "job:", which list() reads. */
const T = "jobtable:";
/** A person's jobs today, by person (lib/context.ts): one member cannot spend the family's day. */
const DAY = (person: string) => `jobs:day:${person}`;

/** Each a person's own: one member's jobs neither block nor prune another's. One that waits for its person is not running. */
export const MAX_RUNNING = 3;
/** And this many of theirs may wait for an answer. */
export const MAX_WAITING = 5;
/** Running in the whole house at once, besides questions for Hermes: they share the owner's one plan with the family's own questions. */
export const HOUSE_RUNNING = 6;
/** Looked at at once, besides Hermes: on the plan each is a stream. */
export const MAX_IN_HAND = 3;
/** Tokens one person's jobs may use of the plan in a day: one member cannot use up what the house shares. */
export const DAILY_PLAN_TOKENS = 5_000_000;
const TOKENS = (person: string) => `jobs:tokens:${person}`;
export const DAILY_JOBS = 30;
/** Thorough jobs a person may start in a day, beside research's own month: each costs many times an ordinary one. */
export const DAILY_THOROUGH = 5;
const THOROUGH = (person: string) => `jobs:thorough:${person}`;
export const KEEP_JOBS = 30;
/** Steps a job gets, and with its checklist moving; then it writes what it has (lib/job-guards.ts). */
export const MAX_STEPS = 25;
export const MAX_STEPS_GOING = 60;
/** For each round of Claude Code's on its person's Mac, a job has this many steps more, and this long more, to read it and answer it. */
export const ROUND_STEPS = 2;
export const ROUND_MS = 3 * 60_000;
export const RESEARCH_MAX_STEPS = 40;
export const RESEARCH_MAX_MS = 45 * 60_000;
/** The check of a research report gets this long more, however late the report was written. */
export const RESEARCH_CHECK_MS = 10 * 60_000;
export const RESEARCH_MONTHLY_DEFAULT = 10;
const RESEARCH_MONTH = "jobs:research:month";
/** Whether start_job was refused for the month's research cap (create, below), so typed chat can show it as a limit, not a failure. */
export const isResearchCap = (said: string): boolean => /research jobs (for this month have been used|are switched off)/.test(said);
/** And this long. */
export const MAX_JOB_MS = 60 * 60_000;
/** Out of time, it is let finish the step it is on and write what it has for this long more, and is then stopped. */
export const WRAP_MS = 15 * 60_000;
export const MAX_TASK = 4000;
/** What a person tells a job at once. */
const MAX_TELL = 1000;
/** Kept whole in the Jobs panel; the alert carries only the summary. */
const MAX_RESULT = 20_000;
/** How long to wait before looking again: quickly at first, then less often. */
const BACKOFF_S = [4, 6, 10, 15, 20, 30];

/** Research as a team: how many teams, and the angles they take when planning them does not work. */
export const TEAMS = 3;
export const TEAM_ANGLES: readonly TeamAngle[] = [
  {
    name: "the record",
    brief: "What makers, official sources and published data say: specifications, prices in the user's currency, and what is available where they live, as of now.",
  },
  {
    name: "the people who use it",
    brief: "What happens in practice: independent tests and reviews, owners and users, forums, complaints, failures and recalls.",
  },
  {
    name: "the case against",
    brief: "Question the obvious answer: alternatives, the whole cost over time, hidden costs and conditions, and what is about to change.",
  },
];
/** The teams have this long from the start; those still working then are looked at once more and stopped, and the merge goes ahead. */
export const TEAM_MS = 35 * 60_000;
/** Responses a team's own chain may take. */
export const TEAM_MAX_STEPS = 12;
/** What a team may put on the board, and how long each finding may be. */
export const SHARES_PER_TEAM = 4;
export const FINDING_MAX = 500;

/* ---------- what a job may use ------------------------------------------------ */

/**
 * Jarvis's own tools that only read, as a job is handed them. Anything that
 * sends, books, switches or remembers is left out; so are some that only
 * read (music_state, family_messages), which say so themselves (`reads`,
 * tools/registry.ts) for a Home tile and are still not a job's.
 */
const READ_TOOLS = new Set([
  "recall", "car_state", "directions", "place_info", "look_at_camera",
  "mail_check", "mail_search", "contacts_lookup", "calendar_check", "routine_list",
  "job_results", "time_in",
]);

/**
 * An MCP tool is taken only if its name says it reads and nothing in it says
 * it writes. Measured against Home Assistant's: ha_get_state, ha_get_history,
 * ha_search, ha_get_overview, ha_list_floors_areas, ha_get_todo,
 * ha_config_get_calendar_events in; ha_call_service, ha_bulk_control,
 * ha_set_todo_item, ha_eval_template out. An unrecognised name is left out:
 * the safe way to be wrong.
 */
const WRITES = /(set|call|control|create|update|delete|remove|send|write|turn|toggle|eval|run|exec|bulk|start|stop|lock|open|close|move|add|play|pause|arm)/;
const READS = /(^|_)(get|list|search|find|query|read|history|overview|lookup|state|todo)(_|$)/;

/**
 * Whether a tool only reads, for what runs it with nobody pressing anything
 * (a Home tile's reading, lib/panel-tiles.ts). What it says of itself comes
 * first (`reads`: Jarvis's own tools that only look something up, and a
 * component's as an admin classed it, lib/components.ts, whatever its name);
 * an MCP server's goes by its name, as above; anything else is taken to act.
 */
export function readsOnly(t: { name: string; reads?: boolean }): boolean {
  if (t.reads !== undefined) return t.reads;
  const i = t.name.indexOf("__");
  if (i < 0) return false;
  const own = t.name.slice(i + 2).toLowerCase();
  return !WRITES.test(own) && READS.test(own);
}

/** Their past, which a job's helper does not look into: what it needs of it, the job puts in its brief. */
const PAST_TOOLS = new Set(["recall", "job_results"]);

/** What a job on the web is handed besides its searches: nothing of its person's, and nothing that remembers. */
const WEB_TOOLS = new Set(["time_in", "place_info"]);
export const webTool = (t: { name: string }): boolean => WEB_TOOLS.has(t.name);

/** What a job is handed to read with: of Jarvis's own, those named above and no others; of the rest, what only reads. */
export function jobTool(t: { name: string; reads?: boolean }): boolean {
  return t.name.includes("__") ? readsOnly(t) : READ_TOOLS.has(t.name);
}

/** What a job Jarvis started by itself (Job.held) is handed: Jarvis's own reading tools, nothing it could propose, nothing of a server's or a component's. */
export const heldTool = (t: { name: string }): boolean => READ_TOOLS.has(t.name);

/** What a helper of a job on its person's own things is handed to read with: less than the job, never more. */
export const helperTool = (t: { name: string; reads?: boolean }): boolean => jobTool(t) && !PAST_TOOLS.has(t.name);

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
/** A separate workshop folder id for files staged before a job is made; the runner accepts up to 40 letters/digits. */
export const STAGED_ID = /^jw[0-9a-f]{32}$/;
export const newStagedJobId = () => `jw${crypto.randomUUID().replace(/-/g, "")}`;
const newJobId = () => {
  let s = "j";
  for (const b of crypto.getRandomValues(new Uint8Array(9))) s += ALPHABET[b & 31];
  return s;
};

/**
 * The SUMMARY: line the job was asked for, or failing that its first two
 * sentences. `whole` is everything, summary included, for when it is short
 * enough to send as it is.
 */
/** How long, and how many steps, a job of each kind may take. `rounds`: Claude Code's on its person's Mac so far, each given its own (lib/mac-build.ts). */
export function limitsOf(engine: JobEngine, rounds = 0): Limits {
  const more = Math.min(Math.max(rounds, 0), MAX_ROUNDS);
  return engine === "research"
    ? { maxMs: RESEARCH_MAX_MS, maxSteps: RESEARCH_MAX_STEPS, going: RESEARCH_MAX_STEPS }
    : { maxMs: MAX_JOB_MS + more * ROUND_MS, maxSteps: MAX_STEPS + more * ROUND_STEPS, going: MAX_STEPS_GOING + more * ROUND_STEPS };
}

/**
 * A report with its sources listed at the end, from the web search's own
 * citations rather than the model's memory of them: each URL once, at most
 * fifteen, in the order first cited. Within MAX_RESULT, which finish() keeps:
 * a long report is shortened to make room for the list, rather than the list
 * being what is cut.
 */
export function withSources(text: string, cited: readonly Cited[]): string {
  const lines = sourcesOf(cited, 15).map((c) => `- ${c.title ? `${c.title}: ` : ""}${c.url}`);
  if (!lines.length) return text;
  const list = `\n\nSources:\n${lines.join("\n")}`;
  const body = text.trimEnd();
  return body.length + list.length <= MAX_RESULT ? body + list : `${body.slice(0, MAX_RESULT - list.length - 1).trimEnd()}…${list}`;
}

/** How long to wait before looking at a response again, from when it started: quickly at first, then less often. */
export function nextLook(updatedAt: number, now: number): number {
  const waited = Math.round((now - updatedAt) / 1000);
  return (BACKOFF_S.find((s) => s > waited) ?? BACKOFF_S[BACKOFF_S.length - 1]!) * 1000;
}

/* ---------- research handed to Hermes -------------------------------------------- */

/** Whether `j` is finished research of `who`'s person (their devices count as them): all that may be handed to Hermes. */
export const ownResearch = (j: Job, who: string): boolean =>
  j.engine === "research" && j.status === "done" && personOfWho(j.createdBy) === personOfWho(who);

export const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * A finished ordinary job, tried again with the stronger model, as the web's
 * Try again harder fills its form (src/app/ui/Jobs.ts again): its brief with
 * what they told it as it worked, their own words it would otherwise get wrong
 * again (not their answers or card changes, which were to its words), its reach,
 * specialty and project. Why not, for any other.
 */
export function harderOf(j: Job): { title: string; task: string; engine: "jarvis"; reach: Reach; mode: "thorough"; specialty?: string; project?: string } | string {
  if (j.engine !== "jarvis" || j.mode || j.build || j.held || (j.status !== "done" && j.status !== "failed")) return "only a finished ordinary job can be tried again harder";
  const task = [j.task, ...(j.told ?? []).filter((t) => !t.to && !t.card).map((t) => t.text)].join("\n\n");
  if (task.length > MAX_TASK) return `with what they told it, its brief is ${task.length} characters, over the ${MAX_TASK} a job takes: it can be shortened and started in Jobs`;
  return { title: j.title, task, engine: "jarvis", reach: j.reach ?? "private", mode: "thorough", ...(j.using ? { specialty: j.using.id } : {}), ...(j.project ? { project: j.project.id } : {}) };
}

/**
 * The finished research of `who`'s that `asked` names: the most recently
 * finished for "latest", else the most recently finished whose title has every
 * word asked for (each the start of one of its words). By when it finished,
 * not started: research runs for up to an hour, several at once, so "that
 * research" is the one just heard about. Not found: what to say, naming what
 * there is.
 */
export function researchFor(jobs: readonly Job[], who: string, asked: string): Job | string {
  const mine = jobs.filter((j) => ownResearch(j, who)).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  const want = wordsOf(asked);
  const hit =
    asked.trim().toLowerCase() === "latest"
      ? mine[0]
      : want.length
        ? mine.find((j) => {
            const has = wordsOf(j.title);
            return want.every((w) => has.some((h) => h.startsWith(w)));
          })
        : undefined;
  if (hit) return hit;
  return `No finished research matches '${asked}'. ${mine.length ? `There is: ${mine.map((j) => `"${j.title}"`).join(", ")}.` : "There is none."}`;
}

/* ---------- research as a team ------------------------------------------------ */

/** A research team's record: without angles while they are planned; given them, a working chain for each. */
export function newTeam(now: number, angles?: readonly TeamAngle[]): TeamRun {
  if (!angles) return { chains: [], board: [] };
  return {
    angles: angles.map((a) => ({ ...a })),
    chains: angles.map((): TeamChain => ({ state: "working", updatedAt: now, nextAt: now, steps: 0, fails: 0, seen: 0 })),
    board: [],
  };
}

/** The planned angles: exactly TEAMS of them, each a short name and a brief; null for anything else. */
export function parseAngles(text: string): TeamAngle[] | null {
  let v: unknown;
  try {
    v = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
  const list = (v as { angles?: unknown } | null)?.angles;
  if (!Array.isArray(list) || list.length !== TEAMS) return null;
  const out: TeamAngle[] = [];
  for (const a of list) {
    const name = typeof a?.name === "string" ? tidy(a.name) : "";
    const brief = typeof a?.brief === "string" ? tidy(a.brief) : "";
    if (!name || !brief || name.length > 40 || brief.length > 400) return null;
    out.push({ name, brief });
  }
  return out;
}

/** A job's chains: a research team's teams, or its helpers. It never has both. */
const runOf = (j: Job): { chains: readonly TeamChain[]; board: TeamRun["board"] } => j.team ?? j.help!;

/** How many more findings team or helper `t` may put on the board. */
export const sharesLeft = (j: Job, t: number): number => Math.max(0, SHARES_PER_TEAM - runOf(j).board.filter((b) => b.team === t).length);

/** What happened to one chain: it started, a look at it, a look that threw, or it was stopped. */
export type TeamEvent = { started: string } | { step: Exclude<Step, { kind: "parked" | "asks" | "helps" | "mac" }> } | { threw: string } | { stopped: string };

/**
 * One event applied to team `t`, or helper `t` (lib/job-helpers.ts): the job
 * as it is after, with the step's usage added and `nextAt` the earliest look
 * any of them needs (now, for the merge or the job, once none is working).
 */
export function teamStep(j: Job, t: number, e: TeamEvent, now: number): Job {
  const chains: (TeamChain & Partial<HelperChain>)[] = runOf(j).chains.map((c) => ({ ...c }));
  const c = chains[t]!;
  let board = runOf(j).board;
  let usage = j.usage;
  const stop = (why: string) => {
    c.state = "stopped";
    c.why = why;
  };
  const next = (id: string) => Object.assign(c, { responseId: id, steps: c.steps + 1, updatedAt: now, nextAt: now + BACKOFF_S[0]! * 1000 });
  if ("started" in e) next(e.started);
  else if ("stopped" in e) stop(e.stopped);
  else if ("threw" in e) {
    c.fails += 1;
    if (c.fails >= 3) stop(j.team ? "OpenAI could not be reached, three times running" : `it failed three times running: ${tidy(e.threw).slice(0, 160)}`);
    else c.nextAt = now + 30_000;
  } else {
    const s = e.step;
    if (s.kind !== "failed" && s.usage) usage = addUsage(usage, s.usage);
    c.fails = 0;
    if (s.kind === "wait") c.nextAt = now + nextLook(c.updatedAt, now);
    else if (s.kind === "continued") {
      // A helper's own (lib/job-helpers.ts): told to write what it has, it is not told twice.
      const deaf = c.cut?.sent;
      if (c.cut && !s.untold) c.cut = { ...c.cut, sent: true };
      if (s.stuck) c.stuck = true;
      if (s.took) c.heard = s.took;
      if (s.shared) {
        // Posted up to the team's allowance; what it was told in reply is all it has now seen.
        const room = sharesLeft(j, t);
        const posts = s.shared.map((f) => tidy(f).slice(0, FINDING_MAX)).filter(Boolean).slice(0, room);
        board = [...board, ...posts.map((text) => ({ team: t, text }))];
        // Helpers post beside each other: what came since it was answered, it has not heard.
        c.seen = s.saw ?? board.length;
      }
      if (deaf) stop(`${c.cut!.why}, and it wrote nothing`);
      // A helper's steps are in what it has (helperOut).
      else if (j.team && c.steps + 1 > TEAM_MAX_STEPS) stop(`it took more than ${TEAM_MAX_STEPS} steps`);
      else next(s.responseId);
    } else if (s.kind === "done") {
      c.state = "reported";
      c.report = j.team ? s.text.slice(0, MAX_RESULT) : reportKept(s.text);
      if (j.team) c.cited = s.cited ?? [];
    } else stop(s.error);
  }
  if (c.state !== "working") {
    delete c.responseId;
    delete c.nextAt;
    delete c.doing;
  }
  const looks = chains.filter((x) => x.state === "working").map((x) => x.nextAt ?? now);
  const run = j.team ? { team: { ...j.team, chains, board } } : { help: { ...j.help!, chains: chains as HelperChain[], board } };
  return { ...j, ...(usage ? { usage } : {}), ...run, nextAt: looks.length ? Math.min(...looks) : now, updatedAt: now };
}

/** The job, and any chain of it still working, due at `at`. */
function dueAt(j: Job, at: number): Job {
  const due = <C extends TeamChain>(all: readonly C[]): C[] => all.map((c) => (c.state === "working" ? { ...c, nextAt: at } : c));
  return { ...j, ...(j.team ? { team: { ...j.team, chains: due(j.team.chains) } } : {}), ...(j.help ? { help: { ...j.help, chains: due(j.help.chains) } } : {}), nextAt: at };
}

/** A look at a job, or at helper `t` of it, by its name: in hand, and due. */
const lookOf = (id: string, t?: number): string => (t === undefined ? id : `${id}#${t}`);
const looksAll = (id: string): string[] => [lookOf(id), ...Array.from({ length: MAX_HELPERS }, (_, t) => lookOf(id, t))];
/** Due looks in the order they are taken: the jobs' own as they came, and helpers' among them by how long each has waited, so one job's never keep another's waiting. */
function inOrder(due: readonly [string, number][]): string[] {
  const own = due.filter(([look]) => !look.includes("#"));
  const theirs = due.filter(([look]) => look.includes("#")).sort((a, b) => a[1] - b[1]);
  const out: string[] = [];
  while (own.length || theirs.length) out.push((own.length && (!theirs.length || own[0]![1] <= theirs[0]![1]) ? own : theirs).shift()![0]);
  return out;
}
/** The looks a running job needs, and when: its own, or while its helpers work, one at each of them. */
function looksAt(j: Job): [string, number][] {
  const theirs = (j.help?.chains ?? []).flatMap((c, t): [string, number][] => (c.state === "working" ? [[lookOf(j.id, t), c.nextAt ?? 0]] : []));
  return theirs.length ? theirs : [[j.id, j.nextAt ?? 0]];
}

/** A job that was waiting for the plan and no longer is: how long it waited is not its time. */
function resumed(j: Job, now: number): Job {
  const { parked, ...rest } = j;
  return parked ? { ...rest, waited: (j.waited ?? 0) + Math.max(0, now - parked.since) } : j;
}

/** A job that waited for its person and no longer does: due now, and how long it waited is not its time. */
function heard(j: Job, now: number): Job {
  const { waits, ...rest } = j;
  return waits ? { ...rest, waited: (j.waited ?? 0) + Math.max(0, now - waits.since), nextAt: now } : j;
}

/** Waiting for its person, or on the Mac it handed its coding to: not one of those running. */
const waiting = (j: Job): boolean => !!j.waits || (!!j.mac && macWaits(j.mac));

/** What it waited on from its Mac is over, as `w` has it now: due now, and how long it waited is not its time. */
function macHeard(j: Job, w: MacWait, now: number): Job {
  const { heard: _h, until: _u, ...rest } = w;
  void _h;
  void _u;
  return { ...j, mac: rest, waited: (j.waited ?? 0) + Math.max(0, now - j.mac!.since), nextAt: now };
}

/** Its session over, for `why`, Jarvis's words. */
const macEnded = (j: Job, why: string, now: number): Job => macHeard(j, { ...j.mac!, phase: "over", end: { at: now, why } }, now);

/** The changes its person has told it of: an answer to what it asked is not one. */
const changesTold = (j: Job): number => (j.told ?? []).filter((t) => !t.by && !t.to).length;

/** What it asked will not be answered: it is told so, and goes on. Nothing is made up for its person. */
function unheard(j: Job, now: number): Job {
  const open = openQuestions(j.asked);
  const ids = new Set(open.map((q) => q.id));
  const next = heard(j, now);
  return {
    ...next,
    nextAt: now,
    asked: (j.asked ?? []).map((q) => (ids.has(q.id) ? { ...q, over: "late" as const } : q)),
    told: [...(j.told ?? []), ...(open.length ? [{ at: now, text: unanswered(numbered(j.asked ?? [], open), "late"), by: "jarvis" as const }] : [])],
  };
}

/** Its hand-off's card, as its person is told of it at once: the job waits on their tap, so no result carries it (lib/mac-build.ts). */
const macAlert = (j: Job, w: MacWait, now: number): Alert => ({
  ...makeAlert({ title: `Waiting for your OK: ${j.title}`, text: `${w.says}\n\nThe job has done its research; Claude Code builds it on your Mac once you tap.` }, "job", now, personOfWho(j.createdBy))!,
  proposals: [{ id: w.card, risk: "irreversible", says: w.says, verb: "Build" }],
});

/** A question of a job's, as its person is told of it: the job's words, under the job's name. */
const askAlert = (j: Job, q: Asked): Alert => ({
  ...makeAlert({ title: `A question: ${j.title}`, text: `${q.text}${q.choices.length ? `\n\n${q.choices.map((c) => `- ${c}`).join("\n")}` : ""}` }, "job", q.at, personOfWho(j.createdBy))!,
  ask: { job: j.id, id: q.id },
});

/** Every response the job has running at OpenAI: its own, and each working team's or helper's. */
export function responseIdsOf(j: Job): string[] {
  return [j.responseId, ...[...(j.team?.chains ?? []), ...(j.help?.chains ?? [])].map((c) => c.responseId)].filter((id): id is string => !!id);
}

/** The pages the teams cited, taken in turn from each, so a list of fifteen has every team's. */
export function teamCited(team: TeamRun): Cited[] {
  const lists = team.chains.map((c) => c.cited ?? []);
  const out: Cited[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
  return out;
}

/** When the reports could not be merged: each team's as it was written, under its angle; null if none reported. */
export function unmerged(team: TeamRun): string | null {
  const done = team.chains.flatMap((c, i) => (c.state === "reported" && c.report ? [{ report: c.report, i }] : []));
  if (!done.length) return null;
  return (
    `SUMMARY: ${splitResult(done[0]!.report).summary}\n\n` +
    "The teams' reports could not be merged or checked, so here is each as it was written." +
    done.map(({ report, i }) => `\n\nTeam ${i + 1}: ${team.angles?.[i]?.name ?? ""}\n${splitResult(report).result}`).join("")
  );
}

/** A team's record once what it wrote is kept elsewhere (the merge's chain, the result): what the panel counts. */
export function slimTeam(team: TeamRun): TeamRun {
  return {
    ...(team.angles ? { angles: team.angles } : {}),
    chains: team.chains.map(({ state, updatedAt, steps, fails, seen, why }) => ({ state, updatedAt, steps, fails, seen, ...(why ? { why } : {}) })),
    board: [],
  };
}

export function splitResult(text: string): { summary: string; result: string; whole: string } {
  const t = text.trim();
  const m = /^\s*\**\s*summary\s*\**\s*:\s*\**\s*(.+?)\s*(?:\n+|$)([\s\S]*)$/i.exec(t);
  if (m) {
    const summary = m[1]!.trim();
    const rest = (m[2] ?? "").trim();
    return { summary, result: rest || summary, whole: rest ? `${summary}\n\n${rest}` : summary };
  }
  const sentences = t.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/);
  return { summary: sentences.slice(0, 2).join(" ").slice(0, 400), result: t, whole: t };
}

/** Longer than this, the alert carries the summary and points at the Jobs panel. */
const ALERT_WHOLE = 700;

const clean = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, max) : "";

export class Jobs {
  private storage: Storage;
  private deps: () => Promise<JobDeps>;
  /** The looks in hand (lookOf), and how to stop each: one at a job, or at a helper, at a time, whatever the alarm does meanwhile. */
  private live = new Map<string, { look: Promise<void>; stop: AbortController; hermes: boolean }>();
  /** When each look is due: read once, then kept as jobs are saved, so nothing lists every result to find out. */
  private due = new Map<string, number>();
  private read: Promise<void> | null = null;
  /** ASKS, read once and then kept as jobs are saved. */
  private asks: Promise<Set<string>> | null = null;
  /** What is kept of running jobs, one change at a time: a step's calls run together (note), and a job's helpers are looked at together (edit). */
  private noting: Promise<void> = Promise.resolve();
  /** handOff's, by job id: the last claim of each, settled whatever came of it, for the next to wait on. */
  private claims = new Map<string, Promise<void>>();

  constructor(storage: Storage, deps: () => Promise<JobDeps>) {
    this.storage = storage;
    this.deps = deps;
  }

  private async waiting(): Promise<Map<string, number>> {
    // One saved while this was being read is already here, and newer than what was read.
    this.read ??= this.list().then((all) => {
      for (const j of all) if (j.status === "running") for (const [look, at] of looksAt(j)) if (!this.due.has(look)) this.due.set(look, at);
    });
    await this.read;
    return this.due;
  }

  async list(who?: string): Promise<Job[]> {
    const all = [...(await this.storage.list<Job>({ prefix: J })).values()].sort((a, b) => b.createdAt - a.createdAt);
    return who ? all.filter((j) => j.createdBy === who) : all;
  }

  get(id: string): Promise<Job | undefined> {
    return this.storage.get<Job>(J + id);
  }

  private async save(j: Job): Promise<void> {
    const looks = j.status === "running" ? looksAt(j) : [];
    for (const look of looksAll(j.id)) if (!looks.some(([x]) => x === look)) this.due.delete(look);
    for (const [look, at] of looks) this.due.set(look, at);
    const kept = this.storage.put(J + j.id, j);
    await this.askIs(j.id, j.status === "running" && openQuestions(j.asked).length > 0);
    await kept;
  }

  private asksNow(): Promise<Set<string>> {
    return (this.asks ??= this.storage.get<string[]>(ASKS).then((ids) => new Set(ids ?? [])));
  }

  private async askIs(id: string, on: boolean): Promise<void> {
    const ids = await this.asksNow();
    if (on === ids.has(id)) return;
    if (on) ids.add(id);
    else ids.delete(id);
    await this.storage.put(ASKS, [...ids]);
  }

  private async drop(j: Job): Promise<boolean> {
    const { id } = j;
    for (const look of looksAll(id)) this.due.delete(look);
    // Its files go with it. A workshop that is off forgets them by itself (docker/workshop/runner.mjs).
    if (j.mode === "files") await (await this.deps()).workshop?.("end", id).catch(() => {});
    await this.helpersGone(j, await this.deps());
    await this.askIs(id, false);
    await clearChain(this.storage, id);
    await this.storage.delete(T + id);
    return this.storage.delete(J + id);
  }

  async create(
    input: { title?: unknown; task?: unknown; engine?: unknown; reach?: unknown; mode?: unknown; repo?: unknown; team?: unknown; from?: unknown; table?: unknown; helpers?: unknown; coder?: unknown },
    by: { who: string; grants: readonly Grant[]; using?: { id: string; name: string } | null; project?: { id: string; name: string; rules: readonly string[]; files: readonly { n: number }[] } | null; routine?: { id: string; name: string }; cap?: number; held?: true },
    now = Date.now(),
    /** handOff's: the id its key gives (lib/handoff.ts handOffJobId), claimed under its lock; or one State.createJob checked is new, under which start_job already put what was attached. */
    fixedId?: string,
  ): Promise<Job | string> {
    const task = clean(input.task, MAX_TASK);
    if (!task) return "a job needs a task: what to find out or work through";
    const engine: JobEngine = input.engine === "hermes" ? "hermes" : input.engine === "research" ? "research" : "jarvis";
    // First: what `from` names must not be pruned by this very create, after it was accepted.
    await this.prune(now);
    // Research handed to Hermes: only the caller's own, and finished. Other engines ignore it.
    let from: string | undefined;
    if (engine === "hermes" && input.from !== undefined && input.from !== null) {
      const src = typeof input.from === "string" && input.from ? await this.get(input.from) : undefined;
      if (!src || !ownResearch(src, by.who)) return "there is no finished research of yours with that id";
      from = src.id;
    }
    // Research as a team: a way of doing research, and one at a time. It takes one of the month's research jobs, the owner's choice.
    // Into a table: a research team that fills rows, so one too.
    const table = engine === "research" && input.table === true;
    const team = engine === "research" && (input.team === true || table);
    const all = await this.list();
    const person = personOfWho(by.who);
    if (all.filter((j) => j.status === "running" && !waiting(j) && personOfWho(j.createdBy) === person).length >= MAX_RUNNING) {
      return `${MAX_RUNNING} jobs are already running; wait for one to finish`;
    }
    if (team && all.some((j) => j.status === "running" && j.team)) return "a research team is already working; wait for it to finish";
    if (engine !== "hermes" && all.filter((j) => j.status === "running" && !waiting(j) && j.engine !== "hermes").length >= HOUSE_RUNNING) {
      return `${HOUSE_RUNNING} jobs are already running in the house; wait for one to finish`;
    }
    const today = new Date(now).toISOString().slice(0, 10);
    if (engine !== "hermes" && (await this.tokensToday(person, now)) >= DAILY_PLAN_TOKENS) {
      return "today's share of the ChatGPT plan for background work has been used; it starts again tomorrow";
    }
    const day = (await this.storage.get<{ day: string; n: number }>(DAY(person))) ?? { day: today, n: 0 };
    const n = day.day === today ? day.n : 0;
    if (n >= DAILY_JOBS) return `the limit of ${DAILY_JOBS} jobs a day has been reached`;
    const thorough = engine === "jarvis" && input.mode === "thorough";
    if (thorough) {
      const t = (await this.storage.get<{ day: string; n: number }>(THOROUGH(person))) ?? { day: today, n: 0 };
      const used = t.day === today ? t.n : 0;
      if (used >= DAILY_THOROUGH) return `the limit of ${DAILY_THOROUGH} thorough jobs a day has been reached; an ordinary one can still be started`;
      await this.storage.put(THOROUGH(person), { day: today, n: used + 1 });
    }
    if (engine === "research") {
      const deps = await this.deps();
      if (deps.researchBlocked) return deps.researchBlocked;
      const limit = deps.researchLimit ?? RESEARCH_MONTHLY_DEFAULT;
      const month = today.slice(0, 7);
      const used = (await this.storage.get<{ month: string; n: number }>(RESEARCH_MONTH)) ?? { month, n: 0 };
      const m = used.month === month ? used.n : 0;
      if (limit <= 0) return "research jobs are switched off in settings";
      if (m >= limit) return `the ${limit} research jobs for this month have been used; the limit is in Settings → OpenAI`;
      await this.storage.put(RESEARCH_MONTH, { month, n: m + 1 });
    }
    await this.storage.put(DAY(person), { day: today, n: n + 1 });

    const job: Job = {
      id: fixedId ?? newJobId(),
      title: clean(input.title, 80) || task.split(/[.?!\n]/)[0]!.slice(0, 80),
      task,
      engine,
      status: "running",
      createdBy: by.who,
      grants: [...by.grants],
      createdAt: now,
      updatedAt: now,
      nextAt: now,
      steps: 0,
      attempts: 0,
      ...(engine === "jarvis" ? { reach: input.reach === "web" || input.mode === "build" ? ("web" as const) : ("private" as const) } : {}),
      ...(thorough ? { mode: "thorough" as const } : engine === "jarvis" && (input.mode === "files" || input.mode === "build") ? { mode: "files" as const } : {}),
      ...(engine === "jarvis" && input.mode === "build" ? { build: true as const, ...(typeof input.repo === "string" && input.repo ? { repo: input.repo } : {}), ...(input.coder === "claude_code" ? { coder: "claude_code" as const } : {}) } : {}),
      ...(by.routine ? { routine: { id: by.routine.id, name: by.routine.name } } : {}),
      ...(by.cap !== undefined ? { cap: by.cap } : {}),
      ...(engine === "jarvis" && by.using ? { using: { id: by.using.id, name: by.using.name } } : {}),
      ...(engine === "jarvis" && by.project ? { project: { id: by.project.id, name: by.project.name } } : {}),
      ...(engine === "jarvis" && by.project && (input.reach === "web" || input.mode === "build") ? { pinned: { rules: [...by.project.rules], files: by.project.files.map((f) => f.n) } } : {}),
      ...(engine === "jarvis" && input.helpers === true ? { help: { chains: [], board: [] } } : {}),
      ...(by.held ? { held: true as const } : {}),
      ...(team ? { team: newTeam(now) } : {}),
      ...(table ? { table: {} } : {}),
      ...(from ? { from } : {}),
    };
    await this.save(job);
    return job;
  }

  /**
   * A job Jarvis starts by itself from a question out of hops (lib/router.ts handOff): at most one for one logical
   * asking (lib/handoff.ts HandOffKey) of one person, for as long as Jobs keeps it (prune, remove). Its id is the
   * key's hash, so the job is its own record of the key: written with it in one put, found after a restart, and gone
   * with it. Callers with the same id wait their turn here, in this one object, from before it is looked for until it
   * is made or refused; one found is given back before any limit is counted or checked. `existing` tells which.
   * Every other job, started by hand, by a routine or as research, goes through create alone, as before.
   */
  async handOff(
    input: { title?: unknown; task?: unknown },
    by: { who: string; grants: readonly Grant[] },
    key: HandOffKey,
    now = Date.now(),
  ): Promise<{ job: Job; existing: boolean } | string> {
    if (!validHandOffKey(key)) return "no hand-off without the request's own id";
    const person = personOfWho(by.who);
    const id = await handOffJobId(person, key);
    const before = this.claims.get(id) ?? Promise.resolve();
    const mine = before.then(async (): Promise<{ job: Job; existing: boolean } | string> => {
      const old = await this.get(id);
      if (old) return old.held === true && personOfWho(old.createdBy) === person ? { job: old, existing: true } : "that job is not one of yours";
      const job = await this.create({ title: input.title, task: input.task, engine: "jarvis", reach: "private" }, { who: by.who, grants: by.grants, held: true }, now, id);
      return typeof job === "string" ? job : { job, existing: false };
    });
    // Refused or thrown, the next with this id goes on all the same.
    const settled = mine.then(() => {}, () => {});
    this.claims.set(id, settled);
    try {
      return await mine;
    } finally {
      if (this.claims.get(id) === settled) this.claims.delete(id);
    }
  }

  async cancel(id: string, now = Date.now()): Promise<Job | string> {
    const was = await this.edit(id, (j) => {
      const { nextAt: _n, parked: _p, doing: _d, waits: _w, ...rest } = j;
      void _n;
      void _p;
      void _d;
      void _w;
      return { ...rest, status: "cancelled", finishedAt: now, updatedAt: now, ...(j.team ? { team: slimTeam(j.team) } : {}), ...(j.help ? { help: slimHelpers(j.help) } : {}) };
    });
    if (!was) return (await this.get(id)) ?? "no such job";
    const { before, after: j } = was;
    const running = responseIdsOf(before);
    // A step streaming here is let go at once, rather than paid for to its end.
    for (const look of looksAll(id)) this.live.get(look)?.stop.abort();
    const deps = await this.deps();
    for (const id of running) await deps.cancel({ ...j, responseId: id }).catch(() => {});
    await this.macStop(before, deps);
    await clearChain(this.storage, id);
    // What it spent before it was stopped still counts in Settings → Usage.
    await deps.record?.(usageEntry(j, false, now)).catch(() => {});
    if (j.mode === "files") await deps.workshop?.("rest", id).catch(() => {});
    await this.helpersGone(j, deps);
    return j;
  }

  /** Its helpers' folders go, and any of them the workshop did not hear of when it ended: what they made for the job is in the job's. */
  private async helpersGone(j: Job, deps: JobDeps): Promise<void> {
    if (j.mode === "files") for (const t of (j.help?.chains ?? []).keys()) await deps.workshop?.("end", helperId(j.id, t)).catch(() => {});
  }

  /** Its person stops one of its helpers: the others go on, and the job is told it was stopped. */
  async stopHelper(id: string, t: number, now = Date.now()): Promise<Job | string> {
    const was = await this.edit(id, (j) => (j.help?.chains[t]?.state === "working" ? teamStep(j, t, { stopped: STOPPED }, now) : j));
    if (!was) return "it is not working any more";
    const c = was.before.help?.chains[t];
    if (!c) return "there is no such helper";
    if (c.state !== "working") return c.state === "reported" ? "it has already reported" : "it was already stopped";
    this.live.get(lookOf(id, t))?.stop.abort();
    const deps = await this.deps();
    if (c.responseId) await deps.cancel({ ...was.after, responseId: c.responseId }).catch(() => {});
    if (was.after.mode === "files") await deps.workshop?.("end", helperId(id, t)).catch(() => {});
    return was.after;
  }

  /** A research job that never started gives its monthly slot back. */
  private async refundResearch(createdAt: number): Promise<void> {
    const month = new Date(createdAt).toISOString().slice(0, 7);
    const used = await this.storage.get<{ month: string; n: number }>(RESEARCH_MONTH);
    if (used && used.month === month && used.n > 0) await this.storage.put(RESEARCH_MONTH, { month, n: used.n - 1 });
  }

  /** The job as stored now, if it is still running; null if it was cancelled or removed meanwhile. */
  private async stillRunning(id: string): Promise<Job | null> {
    const cur = await this.get(id);
    return cur && cur.status === "running" ? cur : null;
  }

  async remove(id: string): Promise<boolean> {
    const j = await this.get(id);
    if (!j) return false;
    if (j.status === "running") await this.cancel(id);
    return this.drop(j);
  }

  /** A table job's rows, with its columns; null for any other job, or one that came back as prose. */
  async table(id: string): Promise<{ columns: string[]; rows: string[][] } | null> {
    return (await this.storage.get<{ columns: string[]; rows: string[][] }>(T + id)) ?? null;
  }

  /** When the first look that is not already in hand is due; what is in hand keeps the object awake itself (state.ts going), and is followed by whatever waits its turn. */
  async nextWake(now = Date.now()): Promise<number | null> {
    let next: number | null = null;
    for (const [look, at] of await this.waiting()) if (!this.live.has(look) && (at > now || this.room()) && (next === null || at < next)) next = at;
    return next === null ? null : Math.max(next, now);
  }

  private room(): boolean {
    return [...this.live.values()].filter((l) => !l.hermes).length < MAX_IN_HAND;
  }

  /**
   * Start a look at every job that is due and not already in hand, and at every
   * helper of one; each, as it ends (never rejected). The object hands them to waitUntil (state.ts): a step
   * on the ChatGPT plan streams here for minutes, and a reminder, the house or
   * a tap waits for none of them. Cut short with the object (an update, a
   * restart), a job is due as it was, and the alarm takes it up again.
   */
  async begin(now = Date.now()): Promise<Promise<void>[]> {
    const names = inOrder([...(await this.waiting())].filter(([look, at]) => at <= now + 1000 && !this.live.has(look)));
    if (!names.length) return [];
    const deps = await this.deps();
    const looks: Promise<void>[] = [];
    for (const name of names) {
      const [id = "", at] = name.split("#");
      const j = await this.stillRunning(id);
      const hermes = j?.engine === "hermes";
      // Gone, or ended, since it was read: not due again, or the alarm would wake for it for ever.
      if (!j) this.due.delete(name);
      if (!j || this.live.has(name) || (!hermes && !this.room())) continue;
      const stop = new AbortController();
      const look = (at !== undefined ? this.advanceHelper(j, Number(at), deps, now, stop.signal) : hermes ? this.advanceHermes(j, deps, now, stop.signal) : this.advanceJarvis(j, deps, now, stop.signal))
        .catch((e) => this.finish(j, deps, now, { error: e instanceof Error ? e.message : String(e) }))
        .catch((e) => console.error("job", id, e instanceof Error ? e.message : String(e)))
        .finally(() => this.live.delete(name));
      this.live.set(name, { look, stop, hermes });
      looks.push(look);
    }
    return looks;
  }

  /** Advance every job that is due, to the end of each look. */
  async tick(now = Date.now()): Promise<void> {
    await Promise.all(await this.begin(now));
  }

  /** Waiting for the plan: the job, and any team or helper of it still working, due again when the plan is. */
  private async park(id: string, until: number, now: number): Promise<void> {
    // Moved to the key while this step was finding it so: it goes on there.
    await this.edit(id, (cur) => (cur.onKey ? dueAt(cur, now) : { ...dueAt(cur, until), parked: { since: cur.parked?.since ?? now, until } }));
  }

  /** Its person moved it to the API key rather than wait for the plan: due at once, there. */
  async useKey(id: string, now = Date.now()): Promise<Job | string> {
    const moved = await this.edit(id, (j) => ({ ...dueAt(resumed(j, now), now), onKey: true as const }));
    return moved?.after ?? "no such job running";
  }

  /** Work on what is kept, after the work before it: its helpers' steps and its person change one job at once. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.noting.then(work);
    this.noting = done.then(() => {}, () => {});
    return done;
  }

  /** A running job as `change` makes it, kept, and as it was before; null once it is not running. */
  private edit(id: string, change: (j: Job) => Job): Promise<{ before: Job; after: Job } | null> {
    return this.inTurn(async () => {
      const before = await this.stillRunning(id);
      if (!before) return null;
      const after = change(before);
      await this.save(after);
      return { before, after };
    });
  }

  /** What helper `t`'s step says of itself while it runs: its list is its own, and what it ran is said to be its. */
  private async noteHelper(id: string, t: number, s: Said): Promise<void> {
    await this.edit(id, (j) => {
      const c = j.help?.chains[t];
      const ran = (x: Job): Job => (s.ran ? { ...x, ran: withRan(x.ran, { ...s.ran, by: t + 1 }) } : x);
      // Ended, its list and the rest are as they were; how what it ran ended is still known.
      if (c?.state !== "working") return ran(j);
      const next = withHelper(j, t, {
        ...(s.todo ? { todo: s.todo } : {}),
        ...(s.doing ? { doing: s.doing } : {}),
        ...(s.handed ? { handed: [...(c.handed ?? []).filter((f) => f.path !== s.handed!.path), s.handed] } : {}),
      });
      return ran(next);
    }).catch((e) => console.warn("job", id, "not noted:", e instanceof Error ? e.message : String(e)));
  }

  /** What a step says of itself while it runs (lib/job-tools.ts), kept at once for whoever is watching. Its card is the job's to set only once. */
  private note(id: string, s: Said): Promise<void> {
    return this.inTurn(async () => {
      const cur = await this.stillRunning(id);
      if (!cur) return;
      const ticked = s.todo && doneLines(s.todo) > doneLines(cur.todo);
      const asked = cur.asked ?? [];
      // Once each: a step cut short before it was kept is run again, and asks again.
      const q: Asked | null = s.ask && asked.length < MAX_ASKED && !asked.some((a) => a.text === s.ask!.text) ? { id: `q${asked.length + 1}`, at: Date.now(), ...s.ask } : null;
      await this.save({
        ...cur,
        ...(s.card && !cur.card ? { card: s.card } : {}),
        ...(s.todo ? { todo: s.todo } : {}),
        ...(ticked ? { ticked: cur.steps } : {}),
        ...(s.doing ? { doing: s.doing } : {}),
        ...(q ? { asked: [...asked, q] } : {}),
        ...(s.file ? { files: withFile(cur.files, s.file) } : {}),
        ...(s.ran ? { ran: withRan(cur.ran, s.ran) } : {}),
      });
      // Kept first, so an answer finds it; told beside the step, which does not wait for a push.
      if (q) void this.deps().then((d) => d.deliver(askAlert(cur, q))).catch(() => {});
    }).catch((e) => console.warn("job", id, "not noted:", e instanceof Error ? e.message : String(e)));
  }

  /** Its person changed its card while it works: what they changed reaches it, in their words, at its next step; one that waits for them takes it now. */
  changeCard(id: string, input: { outcome?: unknown; limits?: unknown; assumptions?: unknown }, now = Date.now()): Promise<Job | string> {
    return this.inTurn(() => this.changing(id, input, now));
  }

  private async changing(id: string, input: { outcome?: unknown; limits?: unknown; assumptions?: unknown }, now: number): Promise<Job | string> {
    const j = await this.stillRunning(id);
    if (!j) return "it is not working any more";
    if (!j.card) return "it has no card";
    if (j.cut) return "it has run out, and is writing what it has";
    const { card, said } = changeCard(j.card, input);
    if (!said) return j;
    if (changesTold(j) >= MAX_TOLD) return `a job is told of ${MAX_TOLD} changes at most`;
    const next = heard({ ...j, card, told: [...(j.told ?? []), { at: now, text: said, card: true as const }] }, now);
    await this.save(next);
    return next;
  }

  /**
   * Its person tells it something while it works: a change, or the answer to
   * one thing it asked (`question`: its id; `skip`, to go on without). It goes
   * as they said it, at its next step, and widens nothing: what it may reach
   * is by what it is handed.
   */
  tell(id: string, input: { text?: unknown; question?: unknown; skip?: unknown }, now = Date.now()): Promise<Job | string> {
    return this.inTurn(() => this.telling(id, input, now));
  }

  private async telling(id: string, input: { text?: unknown; question?: unknown; skip?: unknown }, now: number): Promise<Job | string> {
    const j = await this.stillRunning(id);
    if (!j) return "it is not working any more";
    if (j.engine !== "jarvis") return "only an ordinary job can be told anything while it works";
    if (j.cut) return "it has run out, and is writing what it has";
    const asked = j.asked ?? [];
    const open = openQuestions(asked);
    const which = open.filter((q) => q.id === input.question);
    if (input.question !== undefined && input.question !== null && !which.length) return "that question is not waiting for an answer";
    const skip = input.skip === true && which.length > 0;
    const text = skip ? "" : clean(input.text, MAX_TELL);
    if (!skip && !text) return "there is nothing to tell it";
    const secret = secretShaped(text);
    if (secret) return `not passed on: ${secret.replace(", which memory does not keep", "")}, which a job is never given`;
    if (!which.length && changesTold(j) >= MAX_TOLD) return `a job is told of ${MAX_TOLD} changes at most`;
    const said: Told = skip
      ? { at: now, text: unanswered(numbered(asked, which), "skipped"), by: "jarvis" }
      : { at: now, text, ...(which.length ? { to: numbered(asked, which) } : {}) };
    const ids = new Set(which.map((q) => q.id));
    const next = heard({
      ...j,
      told: [...(j.told ?? []), said],
      ...(ids.size ? { asked: asked.map((q) => (ids.has(q.id) ? { ...q, ...(skip ? { over: "skipped" as const } : { answer: { at: now, text } }) } : q)) } : {}),
    }, now);
    await this.save(next);
    return next;
  }

  /**
   * Its person's tap on its hand-off's card (lib/mac-build.ts): the session
   * begun on that Mac, `who` (null: not theirs, or not linked any more), which
   * must say it got it. One session at a time on a Mac. True once it has; else
   * why nothing was built. It is taken as begun before the Mac is told, so
   * what the Mac says back is never early.
   */
  async macStart(person: string, id: string, mac: string, sum: string, who: string | null, now = Date.now()): Promise<true | string> {
    const j = await this.stillRunning(id);
    if (!j || personOfWho(j.createdBy) !== person) return "Its job is not running any more, so nothing was built.";
    const w = j.mac;
    if (!w || w.phase !== "card" || w.sum !== sum || w.mac !== mac) return "Its job is not waiting for that any more, so nothing was built.";
    if (!who) return `${w.name} is not one of their linked Macs any more, so nothing was built.`;
    const other = (await this.list()).find((o) => o.id !== j.id && o.status === "running" && o.mac?.sent?.who === who && macOpen(o.mac));
    if (other) return `${w.name} is building “${other.title}” for another job: one at a time. Nothing was built.`;
    const deps = await this.deps();
    if (!deps.mac) return "Nothing was built: Macs cannot be reached here.";
    const sent = { id: buildIdOf(j.id), who, at: now };
    // Its card's wait over: not its time.
    const begun = await this.edit(j.id, (x) => (x.mac?.phase === "card" && x.mac.sum === sum ? { ...x, waited: (x.waited ?? 0) + Math.max(0, now - x.mac.since), mac: { ...x.mac, phase: "round", round: 1, sent, since: now, heard: now } } : x));
    if (!begun || begun.after.mac?.sent?.id !== sent.id) return "Its job is not waiting for that any more, so nothing was built.";
    const req: BuildRequest = { op: "build", folder: w.folder, session: w.session, name: j.title, start: { task: j.task, notes: w.notes, repo: !!j.repo } };
    if (await deps.mac(person, who, req, sent.id)) {
      await this.edit(j.id, (x) => (x.mac?.sent?.id === sent.id ? { ...x, nextAt: macUntil(x.mac) } : x));
      return true;
    }
    // Not begun after all: its card's end tells the job (state.ts makeApproved).
    await this.edit(j.id, (x) => {
      if (x.mac?.sent?.id !== sent.id) return x;
      const { sent: _s, heard: _h, ...back } = x.mac;
      void _s;
      void _h;
      return { ...x, waited: begun.before.waited ?? 0, mac: { ...back, phase: "card", round: 0, since: w.since } };
    });
    return `${w.name} did not answer: it may be asleep or off, or have control switched off in its Jarvis app. Nothing was built.`;
  }

  /**
   * The job's answer to a round, or its end, by its call `call` (routes/jobs.ts
   * poll): sent to its Mac, which must say it got it. What it waits on now;
   * else why not, which answers the call.
   */
  async macSend(id: string, call: string, what: { reply: string } | { finish: true }, now = Date.now()): Promise<MacWait | string> {
    const j = await this.stillRunning(id);
    const w = j?.mac;
    if (!j || !w?.sent || w.phase === "over") return "Not sent: no session of Claude Code's is open in this job. Start one with mac_build.";
    if (w.phase !== "turn") return "Not sent: Claude Code is still at work on it; you are told when it stops.";
    if ("reply" in what && w.round >= MAX_ROUNDS) return `Not sent: Claude Code has had its ${MAX_ROUNDS} rounds. Bring what it made with mac_finish.`;
    const deps = await this.deps();
    if (!deps.mac) return "Not sent: Macs cannot be reached here.";
    const { said: _s, ...was } = w;
    void _s;
    const next: MacWait = { ...was, call, since: now, heard: now, ...("reply" in what ? { phase: "round", round: w.round + 1 } : { phase: "finish" }) };
    const taken = await this.edit(j.id, (x) => (x.mac?.phase === "turn" && x.mac.sent?.id === w.sent!.id ? { ...x, mac: next } : x));
    if (!taken || taken.after.mac?.call !== call) return "Not sent: try again.";
    const req: BuildRequest = { op: "build", folder: w.folder, session: w.session, name: j.title, ...("reply" in what ? { round: next.round, reply: what.reply } : { finish: true as const }) };
    if (await deps.mac(personOfWho(j.createdBy), w.sent.who, req, w.sent.id)) return next;
    await this.edit(j.id, (x) => (x.mac?.call === call ? { ...x, mac: w } : x));
    return `Not sent: ${w.name} did not answer; it may be asleep or off, or have control switched off in its Jarvis app. What there is stays on it: finish, saying so.`;
  }

  /** The job a Mac's build is for, while it waits on that build from that Mac; else null. */
  async macPending(who: string, build: string): Promise<Job | null> {
    const id = jobOfBuild(build);
    const j = id ? await this.stillRunning(id) : undefined;
    return j?.mac && j.mac.sent?.id === build && j.mac.sent.who === who && (j.mac.phase === "round" || j.mac.phase === "finish") ? j : null;
  }

  /**
   * What a Mac says of its build (routes/computer.ts), already found to be its
   * (macPending): it still works, or waits for its person's Claude plan; a
   * round is over; what it made is back; or it was stopped there. False when
   * nothing waits for that.
   */
  macHeard(who: string, build: string, r: MacReport, now = Date.now()): Promise<boolean> {
    return this.inTurn(async () => {
      const j = await this.macPending(who, build);
      const w = j?.mac;
      if (!j || !w) return false;
      if (r.state === "working" || r.state === "paused") {
        const { until: _u, ...rest } = w;
        void _u;
        const next: MacWait = { ...rest, heard: now, ...(r.state === "paused" && r.until ? { until: r.until } : {}) };
        await this.save({ ...j, mac: next, nextAt: macUntil(next) });
        return true;
      }
      if (r.state === "said") {
        if (w.phase !== "round" || r.round !== w.round) return false;
        await this.save(macHeard(j, { ...w, phase: "turn", said: { text: r.said.slice(0, MAX_SAID), how: r.how } }, now));
        return true;
      }
      if (r.state === "done") {
        if (w.phase !== "finish") return false;
        await this.save(macHeard(j, { ...w, phase: "over", end: { at: now, files: r.files, left: r.left, path: r.path } }, now));
        return true;
      }
      await this.save(macEnded(j, "its person stopped it on the Mac", now));
      return true;
    });
  }

  /** Its card declined, or tapped but not run (state.ts): it goes on now, told why. False when it no longer waits on that card. */
  macEnd(id: string, why: string, now = Date.now()): Promise<boolean> {
    return this.inTurn(async () => {
      const j = await this.stillRunning(id);
      if (j?.mac?.phase !== "card") return false;
      await this.save(macEnded(j, why, now));
      return true;
    });
  }

  /** A session still open on its Mac when the job ends: stopped there, best effort. Its folder stays. */
  private async macStop(j: Job, deps: JobDeps): Promise<void> {
    const w = j.mac;
    if (!w?.sent || !macOpen(w) || !deps.mac) return;
    await deps.mac(personOfWho(j.createdBy), w.sent.who, { op: "build", folder: w.folder, session: w.session, name: j.title, stop: true }, w.sent.id).catch(() => false);
  }

  /** The jobs of a person's that have asked them something and not had it. */
  async asking(person: string): Promise<Job[]> {
    const out: Job[] = [];
    for (const id of await this.asksNow()) {
      const j = await this.stillRunning(id);
      if (j && personOfWho(j.createdBy) === person && openQuestions(j.asked).length) out.push(j);
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** It has nothing left to do until its person answers: it waits, unless they have by now, or too many of theirs wait already. */
  private async waitFor(j: Job, now: number): Promise<void> {
    if ((j.told ?? []).some((t) => !t.taken)) return this.save({ ...j, nextAt: now });
    const others = (await this.asking(personOfWho(j.createdBy))).filter((o) => o.id !== j.id && o.waits).length;
    if (others >= MAX_WAITING) return this.save(unheard(j, now));
    return this.save({ ...j, waits: { since: now }, nextAt: now + ASK_MS, updatedAt: now });
  }

  private async tokensToday(person: string, now: number): Promise<number> {
    const t = await this.storage.get<{ day: string; n: number }>(TOKENS(person));
    return t?.day === new Date(now).toISOString().slice(0, 10) ? t.n : 0;
  }

  /** What a step used of the plan, counted to whoever started it: one at a time, or of two helpers' one would be lost. */
  private countTokens(j: Job, u: JobUsage | undefined, now: number): Promise<void> {
    if (!u || !onPlan(u.model)) return Promise.resolve();
    const person = personOfWho(j.createdBy);
    return this.inTurn(async () => {
      await this.storage.put(TOKENS(person), { day: new Date(now).toISOString().slice(0, 10), n: (await this.tokensToday(person, now)) + u.input + u.output });
    });
  }

  private async advanceJarvis(j: Job, deps: JobDeps, now: number, stop: AbortSignal): Promise<void> {
    // Its helpers are looked at, each by itself, until the last is done: kept again, so what is due is theirs.
    if (helpersWorking(j)) return void (await this.edit(j.id, (x) => x));
    if (j.parked) {
      j = resumed(j, now);
      await this.save(j);
    }
    if (j.waits) {
      // Woken early (an update): it waits on. A day gone by with no answer, it goes on without one.
      if (now < j.waits.since + ASK_MS) return this.save({ ...j, nextAt: j.waits.since + ASK_MS });
      j = unheard(j, now);
      await this.save(j);
    }
    if (j.mac && macWaits(j.mac)) {
      // The same for its Mac: until its card is tapped, its round is over or its files are back; or its card's time is up, or the Mac has stopped answering.
      if (now < macUntil(j.mac)) return this.save({ ...j, nextAt: macUntil(j.mac) });
      const silent = j.mac.phase !== "card";
      if (silent) await this.macStop(j, deps);
      j = macEnded(j, silent ? `${j.mac.name} stopped answering for half an hour` : "nobody tapped its card in time", now);
      await this.save(j);
    }
    const limits = limitsOf(j.engine, j.mac?.round);
    // One chain, still working: out of its budget it can write what it has. A team's merge, or a report's check, is that already.
    const wraps = !j.team && !j.draft;
    const maxMs = limits.maxMs + (j.draft ? RESEARCH_CHECK_MS : wraps ? WRAP_MS : 0);
    if (now - j.createdAt - (j.waited ?? 0) > maxMs) {
      for (const id of responseIdsOf(j)) await deps.cancel({ ...j, responseId: id }).catch(() => {});
      return this.finish(j, deps, now, { error: `it ran for over ${maxMs / 60_000} minutes and was stopped` });
    }
    // Kept before the step is looked at: cut short while it is told so, it is still known to be out.
    const out = wraps && !j.cut && j.responseId ? outOf(j, limits, j.usage ? costOf(usageEntry(j, true, now)) : 0, now) : null;
    if (out) {
      j = { ...j, cut: { why: out } };
      await this.save(j);
    }
    // Research as a team: while a team is working, the job is its teams.
    if (j.team?.chains.some((c) => c.state === "working")) return this.advanceTeams(j, deps, now, stop);
    const team = j.team;
    const planning = !!team && !team.angles;
    /*
     * Asking OpenAI is a wait during which the job can be cancelled or removed
     * (the Durable Object lets other requests in while it waits on the
     * network). So after each one the job is read again, and a job no longer
     * running is not saved over: that save used to undo the cancel, and the
     * job went on stepping, and spending.
     */
    if (!j.responseId) {
      if (team && !planning && !j.draft && !team.board.length && !team.chains.some((c) => c.state === "reported")) {
        const why = team.chains.map((c, i) => `team ${i + 1}: ${c.why ?? "no report"}`).join("; ");
        return this.finish(j, deps, now, { error: `none of the teams found anything (${why})` });
      }
      // A written report's check, and a team's plan and merge, start the way a job does, so they are cancelled the same way.
      const s = await (j.draft ? deps.check(j, j.draft.responseId, stop) : planning ? deps.plan(j, stop) : team ? deps.merge(j, stop) : deps.start(j, undefined, stop, (s) => this.note(j.id, s)));
      await this.noting;
      if ("parked" in s) return this.park(j.id, s.parked, now);
      if ("error" in s) {
        if (stop.aborted) return;
        // Planning never costs the run: unplanned, the teams take the fixed angles.
        if (planning) {
          const cur = await this.stillRunning(j.id);
          return cur ? this.planned(cur, TEAM_ANGLES, now) : undefined;
        }
        if (j.engine === "research" && !j.draft && !team) await this.refundResearch(j.createdAt);
        return this.finish(j, deps, now, { error: s.error });
      }
      const cur = await this.stillRunning(j.id);
      if (!cur) {
        await deps.cancel({ ...j, responseId: s.responseId }).catch(() => {});
        return;
      }
      return this.save({ ...cur, responseId: s.responseId, steps: cur.steps + 1, nextAt: now + BACKOFF_S[0]! * 1000, updatedAt: now });
    }
    const polled = j.responseId;
    let step: Step;
    try {
      step = await deps.poll(j, undefined, stop, (s) => this.note(j.id, s));
    } catch (e) {
      if (!planning) throw e;
      // The plan could not be looked at: once more in 30 seconds, then the fixed angles.
      const cur = await this.stillRunning(j.id);
      if (!cur?.team) return;
      if (!cur.team.planFails) return this.save({ ...cur, team: { ...cur.team, planFails: 1 }, nextAt: now + 30_000 });
      // Saved before the plan is let go: a cancel while OpenAI is asked then finds this record, and nothing saves over it.
      await this.planned(cur, TEAM_ANGLES, now);
      await deps.cancel(cur).catch(() => {});
      return;
    }
    // What it said of itself is kept before the job is read again below, or one would be saved over the other.
    await this.noting;
    if (step.kind === "parked") return this.park(j.id, step.until, now);
    // Looked at again once it has heard from them: counted when it began to wait.
    const spent = step.kind === "failed" || j.counted === polled ? undefined : step.usage;
    await this.countTokens(j, spent, now);
    const usage = spent ? addUsage(j.usage, spent) : j.usage;
    const cur = await this.stillRunning(j.id);
    if (!cur) {
      // Stopped meanwhile: stop what this step started too, and keep what it spent.
      if (step.kind === "continued") await deps.cancel({ ...j, responseId: step.responseId }).catch(() => {});
      const stopped = await this.get(j.id);
      if (stopped && usage) await this.save({ ...stopped, usage });
      return;
    }
    j = { ...cur, ...(usage ? { usage } : {}) };
    if (step.kind === "asks") return this.waitFor({ ...j, counted: polled }, now);
    if (step.kind === "helps") return this.save({ ...j, counted: polled, help: newHelpers(j, step.call, step.tasks, now), nextAt: now });
    if (step.kind === "mac") {
      // Its card, to be filed with the job; else what it sent the Mac, which the Mac may have answered already (Jobs.macSend).
      if (step.wait.phase !== "card") return this.save({ ...j, counted: polled, nextAt: j.mac && macWaits(j.mac) ? macUntil(j.mac) : now });
      await this.save({ ...j, counted: polled, mac: step.wait, macs: (j.macs ?? 0) + 1, nextAt: macUntil(step.wait) });
      await deps.deliver(macAlert(j, step.wait, now)).catch(() => {});
      return;
    }
    if (step.kind === "wait") {
      j.nextAt = now + nextLook(j.updatedAt, now);
      // updatedAt is when the current step started, so the wait grows while it runs.
      return this.save(j);
    }
    if (step.kind === "continued") {
      // Told to write what it has, it did not: there is no third time.
      if (wraps ? j.cut?.sent : j.steps + 1 > limits.maxSteps) {
        await deps.cancel({ ...j, responseId: step.responseId }).catch(() => {});
        return this.finish(j, deps, now, { error: `${j.cut?.why ?? `it took more than ${limits.maxSteps} steps`} and was stopped` });
      }
      if (j.cut && !step.untold) j.cut = { ...j.cut, sent: true };
      if (step.stuck) j.stuck = true;
      if (step.nudged) j.nudged = true;
      if (step.fresh === "spent") j.cut ??= { why: "it filled every conversation it may have" };
      else if (step.fresh) j.fresh = step.fresh === "noting" ? { n: j.fresh?.n ?? 0, noting: true } : { n: (j.fresh?.n ?? 0) + 1 };
      if (step.took && j.told) j.told = j.told.map((t, i) => (i < step.took! ? { ...t, taken: true as const } : t));
      delete j.doing;
      j.responseId = step.responseId;
      j.steps += 1;
      j.updatedAt = now;
      j.nextAt = now + BACKOFF_S[0]! * 1000;
      return this.save(j);
    }
    if (step.kind === "done") {
      if (j.engine !== "research") return this.finish(j, deps, now, { text: step.text });
      if (planning && j.table) {
        // A plan that gives no columns makes it ordinary team research: a report, not a table.
        const plan = parseTablePlan(step.text, TEAMS);
        if (plan) return this.planned({ ...j, table: { columns: plan.columns } }, plan.angles, now);
        const { table: _, ...prose } = j;
        return this.planned(prose, TEAM_ANGLES, now);
      }
      if (planning) return this.planned(j, parseAngles(step.text) ?? TEAM_ANGLES, now);
      if (!j.draft) {
        // Written (a team's, merged): checked against its sources before anyone is told. The next tick starts the check.
        j.draft = { text: step.text, cited: [...(step.cited ?? []), ...(team ? teamCited(team) : [])], responseId: polled };
        // The merge's chain holds what the teams wrote now; the record need not.
        if (j.team) j.team = slimTeam(j.team);
        delete j.responseId;
        j.updatedAt = j.nextAt = now;
        return this.save(j);
      }
      // A check that answered with notes rather than the report would lose the report. A table's check
      // drops the rows no source backs, so it may come back much shorter: it is judged by still being a table.
      const cols = j.table?.columns;
      const draftTable = !!cols && tableOf(j.draft.text, cols) !== null;
      // Every row taken out: that is the check's answer, and the merge it rejected is not sent instead.
      const none = draftTable ? emptied(step.text) : null;
      if (none !== null) return this.finish({ ...j, draft: undefined }, deps, now, { text: `SUMMARY: ${none}\n\nThe check found no source for any row of the table, so none was kept.` });
      const gaveBack = draftTable && cols ? tableOf(step.text, cols) !== null : step.text.length >= j.draft.text.length / 2;
      if (!gaveBack) return this.finish(j, deps, now, { error: "the check did not give the report back" });
      // The check's own pages first: withSources keeps fifteen, and they back what is sent.
      return this.finish(j, deps, now, { text: step.text, cited: [...(step.cited ?? []), ...j.draft.cited] });
    }
    if (planning) return this.planned(j, TEAM_ANGLES, now);
    return this.finish(j, deps, now, { error: step.error });
  }

  /** A research team's angles are settled: each team starts from its own at the next look. */
  private planned(j: Job, angles: readonly TeamAngle[], now: number): Promise<void> {
    const next: Job = { ...j, team: newTeam(now, angles), updatedAt: now, nextAt: now };
    delete next.responseId;
    return this.save(next);
  }

  /**
   * Research as a team: each working team's chain in turn, the job read again
   * before each, so a team hears what one before it shared a moment ago. A
   * team that fails is stopped and the others go on; only team 1 failing to
   * start ends the run, as research that cannot start does, its slot given back.
   */
  private async advanceTeams(j: Job, deps: JobDeps, now: number, stop: AbortSignal): Promise<void> {
    const late = now - j.createdAt - (j.waited ?? 0) > TEAM_MS;
    const tooLong = { stopped: `it ran for over ${TEAM_MS / 60_000} minutes` };
    for (let t = 0; t < TEAMS; t++) {
      const cur = await this.stillRunning(j.id);
      if (!cur?.team) return;
      const c = cur.team.chains[t];
      if (c?.state !== "working") continue;
      if (!c.responseId) {
        if (late) {
          await this.save(teamStep(cur, t, tooLong, now));
          continue;
        }
        const s = await deps.start(cur, t, stop);
        if (stop.aborted && "error" in s) return;
        if ("parked" in s) return this.park(cur.id, s.parked, now);
        if ("error" in s && t === 0) {
          await this.refundResearch(cur.createdAt);
          return this.finish(cur, deps, now, { error: s.error });
        }
        const after = await this.stillRunning(j.id);
        if (!after) {
          if ("responseId" in s) await deps.cancel({ ...cur, responseId: s.responseId }).catch(() => {});
          return;
        }
        await this.save(teamStep(after, t, "error" in s ? { stopped: s.error } : { started: s.responseId }, now));
        continue;
      }
      // Past the teams' time each is looked at once more, due or not, so a report written since the last look is kept.
      if (!late && (c.nextAt ?? 0) > now + 1000) continue;
      const looked: { step: Step } | { threw: string } = await deps.poll(cur, t, stop).then(
        (step) => ({ step }),
        (x: unknown) => ({ threw: x instanceof Error ? x.message : String(x) }),
      );
      if ("step" in looked && looked.step.kind === "parked") return this.park(cur.id, looked.step.until, now);
      // A team asks nothing of anyone, nor has helpers (routes/jobs.ts): never so.
      if ("step" in looked && (looked.step.kind === "asks" || looked.step.kind === "helps" || looked.step.kind === "mac")) continue;
      const e = looked as TeamEvent;
      if ("step" in e && e.step.kind !== "failed") await this.countTokens(cur, e.step.usage, now);
      const after = await this.stillRunning(j.id);
      if (!after) {
        // Stopped meanwhile: stop what this step started too, and keep what it spent.
        if ("step" in e && e.step.kind === "continued") await deps.cancel({ ...cur, responseId: e.step.responseId }).catch(() => {});
        const stopped = await this.get(j.id);
        const spent = "step" in e && e.step.kind !== "failed" ? e.step.usage : undefined;
        if (stopped && spent) await this.save({ ...stopped, usage: addUsage(stopped.usage, spent) });
        return;
      }
      let next = teamStep(after, t, e, now);
      // A team stopped here may leave a response running: the one it just started, or the one that could not be looked at.
      const left = next.team!.chains[t]!.responseId ?? ("threw" in e ? c.responseId : "step" in e && e.step.kind === "continued" ? e.step.responseId : undefined);
      if (late && next.team!.chains[t]!.state === "working") next = teamStep(next, t, tooLong, now);
      // Saved before that response is let go: a cancel while OpenAI is asked then finds this record, and nothing saves over it.
      await this.save(next);
      if (left && next.team!.chains[t]!.state === "stopped") await deps.cancel({ ...after, responseId: left }).catch(() => {});
    }
  }

  /**
   * One look at helper `t` (lib/job-helpers.ts): started, or its step looked at,
   * beside the other helpers' looks, so every change is made to the job as it
   * stands then (edit). The last one done, the job itself is due.
   */
  private async advanceHelper(j: Job, t: number, deps: JobDeps, now: number, stop: AbortSignal): Promise<void> {
    // Another's step ending does not end the wait for the plan: until then, whoever needs it waits, and the job with them.
    if (j.parked && now + 1000 >= j.parked.until) j = (await this.edit(j.id, (x) => resumed(x, now)))?.after ?? j;
    const c = j.help?.chains[t];
    if (c?.state !== "working") return void (await this.edit(j.id, (x) => x));
    const out = c.responseId && !c.cut ? helperOut(j, t, j.usage ? costOf(usageEntry(j, true, now)) : 0, now) : null;
    if (out) j = (await this.edit(j.id, (x) => withHelper(x, t, { cut: { why: out } })))?.after ?? j;
    const say = (s: Said) => this.noteHelper(j.id, t, s);
    const had = c.responseId;
    const r = await (had ? deps.poll(j, t, stop, say) : deps.start(j, t, stop, say)).catch((e: unknown) => ({ threw: e instanceof Error ? e.message : String(e) }));
    await this.noting;
    if ("parked" in r) return this.park(j.id, r.parked, now);
    if ("kind" in r && r.kind === "parked") return this.park(j.id, r.until, now);
    // A helper asks nothing of anyone, nor has helpers (routes/jobs.ts): never so.
    const e: TeamEvent = "kind" in r ? (r.kind === "asks" || r.kind === "helps" || r.kind === "mac" ? { stopped: "it asked what a helper may not" } : { step: r }) : "responseId" in r ? { started: r.responseId } : "error" in r ? { threw: r.error } : r;
    const spent = "step" in e && e.step.kind !== "failed" ? e.step.usage : undefined;
    await this.countTokens(j, spent, now);
    // Stopped meanwhile, or the job was: what this look found it spent still counts, and what it started is let go.
    const began = "started" in e ? e.started : "step" in e && e.step.kind === "continued" ? e.step.responseId : undefined;
    const add = (x: Job): Job => (spent ? { ...x, usage: addUsage(x.usage, spent) } : x);
    const tooLong = now - j.createdAt - (j.waited ?? 0) > HELPERS_MS + WRAP_MS;
    const kept = await this.edit(j.id, (x) => {
      if (x.help?.chains[t]?.state !== "working") return add(x);
      const next = teamStep(x, t, e, now);
      return tooLong && next.help!.chains[t]!.state === "working" ? teamStep(next, t, { stopped: "the helpers' time was up, and it had written nothing" }, now) : next;
    });
    if (kept?.after.help?.chains[t]?.state === "working") return;
    if (!kept) {
      const ended = await this.get(j.id);
      if (ended && spent) await this.save(add(ended));
    }
    const left = began ?? ("threw" in e || ("step" in e && e.step.kind === "wait") ? had : undefined);
    if (left) await deps.cancel({ ...j, responseId: left }).catch(() => {});
    if (j.mode === "files") await deps.workshop?.("end", helperId(j.id, t)).catch(() => {});
  }

  private async advanceHermes(j: Job, deps: JobDeps, now: number, stop: AbortSignal): Promise<void> {
    // An alarm cut short mid-question (a deploy) is retried once, not forever.
    if (j.attempts >= 2) return this.finish(j, deps, now, { error: "Hermes was interrupted twice" });
    // Research handed over is read now: it may have been pruned or removed since the job was made.
    const reference = j.from ? (await this.get(j.from))?.result : undefined;
    if (j.from && !reference) return this.finish(j, deps, now, { error: "the research to hand over is no longer kept" });
    j.attempts += 1;
    j.nextAt = now + 10 * 60_000; // recorded first: cut short while asking, it is taken up again once Hermes has had its time
    j.updatedAt = now;
    await this.save(j);
    const r = await deps.hermes(j, reference, stop);
    return this.finish(j, deps, Date.now(), r.ok ? { text: r.text } : { error: r.text, ...(r.late ? { late: true } : {}) });
  }

  /** Its file read against its CHECK line, once, as it ends. Whatever keeps it from being read leaves it unchecked: a job is never called wrong for that. */
  private async verifiedOf(j: Job, deps: JobDeps, claim: Claim, now: number): Promise<NonNullable<Job["verified"]>> {
    const files = j.files ?? [];
    const want = claim.file.trim().toLowerCase();
    const base = (name: string) => name.split("/").pop()!.toLowerCase();
    // As named; else by its name alone, where a folder was put before it, and only if that names one.
    const exact = files.find((f) => f.name.toLowerCase() === want);
    const same = files.filter((f) => base(f.name) === base(want));
    const file = exact ?? (same.length === 1 ? same[0] : undefined);
    const kept = { claim, at: now };
    if (!file) return same.length > 1
      ? { ...kept, outcome: "unchecked", why: "more than one given file has that name", file: claim.file }
      : { ...kept, outcome: "failed", why: "no file by that name was given", file: claim.file };
    if (!deps.verify) return { ...kept, outcome: "unchecked", why: "its file could not be read", file: file.name };
    let got: CheckOutcome | null;
    try {
      got = await deps.verify(j, file, claim);
    } catch {
      got = { outcome: "unchecked", why: "its file could not be read" };
    }
    if (!got) got = { outcome: "unchecked", why: "the workshop is not set up, so its file could not be read" };
    return { ...kept, outcome: got.outcome, why: got.why, ...(got.facts ? { facts: got.facts } : {}), file: file.name };
  }

  /** A job ended. A research report comes with its pages uncut (`cited`), so a table is read whole before it is shortened to send. */
  private async finish(j: Job, deps: JobDeps, now: number, out: { text: string; cited?: readonly Cited[] } | { error: string; late?: boolean }): Promise<void> {
    const cur = await this.get(j.id);
    if (!cur || cur.status !== "running") return; // cancelled or removed while it ran
    // Claude Code's session on its Mac, if it ended without bringing back what it made.
    await this.macStop(cur, deps);
    const done = { ...cur, ...j, ...live(cur), finishedAt: now, updatedAt: now };
    delete done.nextAt;
    delete done.parked;
    delete done.doing;
    delete done.waits;
    delete done.counted;
    if ("error" in out) {
      // The check never costs the report: if it did not finish, the report goes out as written.
      // Nor does the merge cost the teams' reports: unmerged, each goes out as it was written.
      const each = done.team ? unmerged(done.team) : null;
      if (done.draft) out = { text: done.draft.text, cited: done.draft.cited };
      else if (each && done.team) out = { text: each, cited: teamCited(done.team) };
    }
    delete done.draft;
    if (done.team) done.team = slimTeam(done.team);
    if (done.help) done.help = slimHelpers(done.help);
    if ("text" in out) {
      // Into a table: its rows kept to download, the result their summary and the first of them.
      const columns = done.table?.columns;
      const t = columns ? tableOf(out.text, columns) : null;
      if (t && columns) {
        await this.storage.put(T + done.id, { columns, rows: t.rows });
        done.table = { columns, rows: t.rows.length };
        out = { text: tableResult(t, columns, withSources("", out.cited ?? [])) };
      } else if (out.cited) out = { text: withSources(out.text, out.cited) };
    }
    // What it made, by code, and last: the app has them to save under the result (src/app/jobWords.ts beside), other channels say where they are.
    const made = done.files?.length ? `In Jobs to download: ${done.files.map((f) => f.name).join(", ")}` : "";
    let alert: Alert;
    if ("text" in out && out.text.trim()) {
      const split = splitResult(out.text);
      let { summary, result, whole } = split;
      let said = "";
      let wrong: string | null = null;
      if (done.engine === "jarvis") {
        // Where its flags are: the body when the answer has a SUMMARY line and one after it, else all of it (an answer
        // in one block is its summary too, and may be nothing but its CHECK line, which is for code alone).
        const hadSummary = /^\s*\**\s*summary\s*\**\s*:/i.test(out.text);
        let f = flagsOf(hadSummary && whole !== summary ? result : hadSummary ? "" : result);
        // A SUMMARY line with nothing after it has the CHECK line as its summary: read there, and say nothing of it.
        if (hadSummary && whole === summary) {
          const own = flagsOf(result);
          if (own.check) {
            f = own;
            summary = own.rest ? splitResult(own.rest).summary : "";
          }
        }
        // With no SUMMARY line the summary is its first sentences, which may be the CHECK line.
        if (!hadSummary && f.rest !== result) summary = f.rest ? splitResult(f.rest).summary : "";
        // A named file that was never given fails; an unavailable or ambiguous read stays unchecked.
        if (f.check && done.mode === "files") {
          done.verified = await this.verifiedOf(done, deps, f.check, now);
          // Stopped or removed while its file was read: what its person did since stands.
          if ((await this.get(j.id))?.status !== "running") return;
          if (done.verified.outcome === "failed") wrong = done.verified.why;
        }
        const all = flagged(done, f);
        // First, so it is among the few a message has room for.
        if (wrong) all.missing.unshift(`Its file does not match what was said: ${wrong}`);
        if (all.missing.length) done.missing = all.missing;
        if (all.assumed.length) done.assumed = all.assumed;
        // Three of each in a message; all of them in Jobs. With no SUMMARY line the result begins with its summary already.
        said = flagLines(all, 3);
        // With no SUMMARY line the flags were the answer's first lines: they are said first.
        whole = (hadSummary ? [summary, said, f.rest] : [said, f.rest]).filter(Boolean).join("\n\n");
        result = f.rest || summary;
      }
      // Out of its budget, what it wrote is what it had: part done, and never called done.
      const short = done.cut?.sent ? done.cut.why : null;
      // A file that is not what it said it is: never called done, whatever else it did.
      done.status = short || wrong ? "failed" : "done";
      if (short) done.error = `Part done: ${short}, and this is what it had by then.`;
      else if (wrong) done.error = `Its file does not match: ${wrong}`;
      done.summary = summary;
      done.result = result.slice(0, MAX_RESULT);
      const evidence = done.verified?.outcome === "passed"
        ? "Checked against its claim: row count or sum in the delivered spreadsheet only."
        : done.verified?.outcome === "unchecked" ? "This spreadsheet check could not be completed." : "";
      alert = {
        ...makeAlert(
          {
            title: short ? `Part done: ${j.title}` : wrong ? `Its file does not match: ${j.title}` : j.engine === "hermes" ? "Hermes answered" : j.engine === "research" ? `Research done: ${j.title}` : `Done: ${j.title}`,
            text: [...(whole.length <= ALERT_WHOLE ? [whole] : [summary, said, "The full result is in Jobs."]), evidence, made].filter(Boolean).join("\n\n"),
          },
          "job",
          now,
          personOfWho(j.createdBy),
        )!,
        job: j.id,
      };
    } else {
      done.status = "failed";
      done.error = "error" in out ? out.error.slice(0, 500) : "it finished without an answer";
      // Hermes past the wait has not failed: it is still working, and says so itself when it is done.
      const title = "late" in out && out.late ? `Still working: ${j.title}` : `Could not finish: ${j.title}`;
      alert = { ...makeAlert({ title, text: made ? `${done.error}\n\n${made}` : done.error, speak: false }, "job", now, personOfWho(j.createdBy))!, job: j.id };
    }
    if (done.files?.length) alert.made = done.files.map(({ n, name, size }) => ({ n, name, size }));
    await this.save(done); // before delivering: a retried alarm must not tell the user twice
    await clearChain(this.storage, done.id);
    const d = await deps.deliver(alert).catch(() => null);
    done.deliveredBy = d?.deliveredBy ?? null;
    // Removed while it was being told (a push can take seconds): gone stays gone.
    if (await this.get(done.id)) await this.save(done);
    await deps.record?.(usageEntry(done, done.status === "done", now)).catch(() => {});
    // How it went, for next time (lib/episodes.ts): not Hermes still working past the wait, which has not failed.
    if (!("late" in out && out.late)) await deps.episode?.(done).catch(() => {});
    if (done.mode === "files") await deps.workshop?.("rest", done.id).catch(() => {});
    await this.helpersGone(done, deps);
  }

  /** Keep each person's newest KEEP_JOBS finished ones: one member's many never prune another's. */
  private async prune(now: number): Promise<void> {
    // Steps a version before the rows kept whole (lib/job-chain.ts), once no job can still be on one.
    for (const [k, s] of await this.storage.list<{ at: number }>({ prefix: "jobplan:" })) if (now - s.at > 2 * 3_600_000) await this.storage.delete(k);
    const kept = new Map<string, number>();
    for (const j of (await this.list()).filter((x) => x.status !== "running")) {
      const person = personOfWho(j.createdBy);
      const n = (kept.get(person) ?? 0) + 1;
      kept.set(person, n);
      if (n > KEEP_JOBS) await this.drop(j);
    }
  }
}
