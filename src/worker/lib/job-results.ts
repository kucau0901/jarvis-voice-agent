import type OpenAI from "openai";
import type { Storage } from "./state-host.ts";
import type { Tool } from "../tools/registry.ts";
import { jobRows } from "./job-chain.ts";
import { linksIn, searchedIn } from "./links.ts";
import { asQuotedData, tidy, unquoted } from "./quote.ts";
import { claimable, type Claim } from "./verify.ts";

/**
 * A tool's long answer, in a job. A job sends its whole exchange at every step,
 * so one answer of a hundred thousand characters (a house's every state, a
 * long thread) is paid for at each step after it, and crowds out the rest.
 *
 * So it is cut once, as it arrives, and never edited later: an exchange that
 * changed behind the model would be paid for whole again, and would no longer
 * be what it answered from. All of it is kept beside the exchange
 * (`jobitem:<job>:big:<n>`), gone with the job, and read on with read_result;
 * so is each short one, which a job that goes on in a new conversation
 * (lib/job-checkpoint.ts) reads again by its number. Every part of it is quoted
 * again, as a cut may have taken the fence's end with it (lib/quote.ts).
 */

/** About ten thousand tokens. */
export const RESULT_MAX = 40_000;
/** As much of one answer as is kept: inside what one row of the object holds. */
export const RESULT_KEPT = 400_000;
/** One reading on, and the passages of one search: inside RESULT_MAX, so neither is cut itself. */
const READ_MAX = 36_000;
const PASSAGE = 700;
const MAX_PASSAGES = 6;

const key = (job: string, n: number) => `${jobRows(job)}big:${n}`;
const countKey = (job: string) => `${jobRows(job)}bigs`;
const WRITER = "WHOEVER WROTE WHAT A TOOL READ";
const chars = (n: number) => n.toLocaleString("en-US");

type Output = OpenAI.Responses.ResponseInput[number];

/** A tool's answer, kept under a number of its own and, when it is long, cut to be read on by it. A picture has none, and stays as it is. */
export async function keepResult(kept: Storage, job: string, o: Output): Promise<{ shown: Output; n?: number }> {
  if (!("output" in o) || typeof o.output !== "string") return { shown: o };
  const whole = unquoted(o.output);
  const n = ((await kept.get<number>(countKey(job))) ?? 0) + 1;
  await kept.put(countKey(job), n);
  await kept.put(key(job, n), whole.slice(0, RESULT_KEPT));
  if (o.output.length <= RESULT_MAX) return { shown: o, n };
  const size = Math.min(whole.length, RESULT_KEPT);
  const shown = {
    ...o,
    output:
      `${asQuotedData(`result ${n}`, whole.slice(0, RESULT_MAX), WRITER)}\n` +
      `(Cut: the first ${chars(RESULT_MAX)} of ${chars(whole.length)} characters. This is result ${n}; read_result reads on or searches it` +
      `${whole.length > size ? `, as far as ${chars(size)}: ask for less, or more narrowly, to see past that` : ""}.)`,
  } as Output;
  return { shown, n };
}

/** Reading on in a long result. Offered to jobs alone (routes/jobs.ts). */
export function readResult(kept: Storage | undefined, job: string): Tool {
  return {
    name: "read_result",
    pace: "fast",
    reads: true,
    description:
      "Read a tool's answer again, or more of one that was cut for length, by the number it was given. Give `find` to see the passages " +
      "around a word or phrase (quicker than reading all of it), or `from` to read on from a character.",
    parameters: {
      type: "object",
      properties: {
        result: { type: "integer", description: "The result's number." },
        from: { type: ["integer", "null"], description: "The character to read on from. Null with find." },
        find: { type: ["string", "null"], description: "A word or phrase to find. Null to read on." },
      },
      required: ["result", "from", "find"],
      additionalProperties: false,
    },
    async run(args) {
      const n = Number(args.result);
      const text = kept && Number.isInteger(n) ? await kept.get<string>(key(job, n)) : undefined;
      if (text === undefined) return `There is no result ${String(args.result)} to read on in.`;
      const find = typeof args.find === "string" ? args.find.trim() : "";
      if (find) {
        const low = text.toLowerCase();
        const want = find.toLowerCase();
        const at: number[] = [];
        // Passages that would overlap are one.
        for (let i = low.indexOf(want); i >= 0; i = low.indexOf(want, i + 1)) if (!at.length || i - at.at(-1)! > PASSAGE) at.push(i);
        if (!at.length) return `"${find.slice(0, 80)}" is not in result ${n}.`;
        const shown = at.slice(0, MAX_PASSAGES).map((i) => {
          const start = Math.max(0, i - PASSAGE / 2);
          return `[from ${start}] ${text.slice(start, i + want.length + PASSAGE / 2)}`;
        });
        return `${at.length} ${at.length === 1 ? "place" : "places"} in result ${n}${at.length > shown.length ? `, the first ${shown.length} shown` : ""}.\n${asQuotedData(`result ${n}`, shown.join("\n\n"), WRITER)}`;
      }
      const from = Math.min(Math.max(0, Math.trunc(Number(args.from) || 0)), text.length);
      const to = Math.min(text.length, from + READ_MAX);
      if (from >= to) return `Result ${n} ends at character ${chars(text.length)}.`;
      return `Result ${n}, characters ${chars(from)} to ${chars(to)} of ${chars(text.length)}.\n${asQuotedData(`result ${n}`, text.slice(from, to), WRITER)}`;
    },
  };
}

/* ---------- what its answer says is missing or assumed ------------------------- */

const MAX_FLAGS = 6;
const FLAG = /^[\s*_-]*(MISSING|ASSUMED)[\s*_]*:[\s*_]*(.+?)[\s*_]*$/i;

/** What a job could not do, and what it took for granted: said first, before its result. */
export interface Flags {
  missing: string[];
  assumed: string[];
}

/** The MISSING:, ASSUMED: and CHECK: lines an answer begins with (JOB_WORK, JOB_FILES), and the rest of it. */
export function flagsOf(text: string): Flags & { rest: string; check?: Claim } {
  const out: Flags = { missing: [], assumed: [] };
  let check: Claim | undefined;
  let checked = false;
  const lines = text.split("\n");
  let i = 0;
  for (; i < lines.length; i++) {
    const m = FLAG.exec(lines[i]!);
    const c = m ? null : CHECK.exec(lines[i]!);
    if (m) (m[1]!.toUpperCase() === "MISSING" ? out.missing : out.assumed).push(tidy(m[2]!).slice(0, 240));
    else if (c) {
      // The first one is the claim; any after it, and one that does not parse, are only taken out.
      if (!checked) check = claimOf(c[1]!);
      checked = true;
    } else if (lines[i]!.trim()) break;
  }
  const rest = lines.slice(i);
  // A model that puts it last instead: it is for code, never for its person to read.
  let end = rest.length - 1;
  while (end >= 0 && !rest[end]!.trim()) end--;
  const late = end >= 0 ? CHECK.exec(rest[end]!) : null;
  if (late) {
    if (!checked) check = claimOf(late[1]!);
    rest.splice(end, 1);
  }
  return { missing: out.missing.slice(0, MAX_FLAGS), assumed: out.assumed.slice(0, MAX_FLAGS), rest: rest.join("\n").trim(), ...(check ? { check } : {}) };
}

/* ---------- what a job says is in a spreadsheet it gave (lib/verify.ts) ---------- */

/** In capitals, as it is asked for: a result that begins "Check: …" in words is the result. */
const CHECK = /^[\s*_`-]*CHECK[\s*_`]*:[\s*_`]*(.*?)[\s*`]*$/;
const PAIR = /\s*([a-z]+)=(?:"([^"]*)"|([^\s"]+))/iy;
const COUNT = /^(?:\d{1,3}(?:,\d{3})+|\d+)$/;
const AMOUNT = /^-?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/;

/**
 * `file=<name> rows=<n> total=<amount> in=<column>`, in any order, a value in double quotes where it has spaces; a file,
 * and rows or a total. Anything else, a key twice or one not known, and there is no claim: a check of half of what was
 * said would pass what nobody checked. Nor is a count past a safe whole number, or an amount past what lib/verify.ts
 * checks (`claimable`): digits enough to make Infinity are no claim, rather than one that could pass.
 */
export function claimOf(said: string): Claim | undefined {
  const got = new Map<string, string>();
  PAIR.lastIndex = 0;
  let at = 0;
  for (let m = PAIR.exec(said); m; m = PAIR.exec(said)) {
    const k = m[1]!.toLowerCase();
    const v = (m[2] ?? m[3] ?? "").trim();
    if (got.has(k) || !["file", "rows", "total", "in"].includes(k) || !v) return undefined;
    got.set(k, v);
    at = PAIR.lastIndex;
  }
  if (said.slice(at).trim()) return undefined;
  const file = got.get("file");
  const rows = got.get("rows");
  const total = got.get("total");
  const col = got.get("in");
  if (!file || (rows === undefined && total === undefined)) return undefined;
  if ((rows !== undefined && !COUNT.test(rows)) || (total !== undefined && !AMOUNT.test(total))) return undefined;
  const claim: Claim = {
    file,
    ...(rows !== undefined ? { rows: Number(rows.replace(/,/g, "")) } : {}),
    ...(total !== undefined ? { total: Number(total.replace(/,/g, "")) } : {}),
    ...(col !== undefined ? { in: col } : {}),
  };
  return claimable(claim) ? claim : undefined;
}

/** The same as words, for a message or a model: at most `most` of each. */
export function flagLines(f: Partial<Flags>, most = MAX_FLAGS): string {
  const part = (head: string, all: readonly string[] | undefined) =>
    all?.length ? `${head}:\n${all.slice(0, most).map((x) => `- ${x}`).join("\n")}${all.length > most ? "\n- …" : ""}` : "";
  return [part("Not done", f.missing), part("Assumed", f.assumed)].filter(Boolean).join("\n\n");
}

/* ---------- the addresses a job has seen --------------------------------------- */

const linksKey = (job: string) => `${jobRows(job)}links`;
const MAX_LINKS = 1_000;

const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);

/** Addresses in a call's answer, but for those the call itself named, which the answer may only be saying back, whole or cut short. */
export function linksBack(args: string, answer: string): string[] {
  let named: string[];
  try {
    named = strings(JSON.parse(args || "{}")).flatMap(linksIn);
  } catch {
    named = linksIn(args);
  }
  return linksIn(answer).filter((l) => !named.some((n) => n.startsWith(l)));
}

/** What `scope` (a helper, lib/job-helpers.ts) saw, seen by the job too. */
export async function takeLinks(kept: Storage, scope: string, job: string): Promise<void> {
  const was = (await kept.get<string[]>(linksKey(job))) ?? [];
  const all = new Set([...was, ...((await kept.get<string[]>(linksKey(scope))) ?? [])]);
  if (all.size > was.length) await kept.put(linksKey(job), [...all].slice(0, MAX_LINKS));
}

/** Addresses in what a step read: its tools' answers (`links`, linksBack), the pages its searches opened, gave or cited, and what it was told. */
export async function noteLinks(kept: Storage, job: string, output: readonly unknown[], texts: readonly string[], links: readonly string[] = []): Promise<Set<string>> {
  const was = (await kept.get<string[]>(linksKey(job))) ?? [];
  const all = new Set([...was, ...searchedIn(output), ...texts.flatMap(linksIn), ...links]);
  if (all.size > was.length) await kept.put(linksKey(job), [...all].slice(0, MAX_LINKS));
  return all;
}
