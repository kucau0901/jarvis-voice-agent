import { makeAlert, type Alert } from "./alerts.ts";
import type { ComputerResult } from "./computer.ts";
import type { Storage } from "./state-host.ts";

/**
 * Commands a person started in the background on one of their Macs
 * (tools/computer.ts, run with background true), kept by handle until a week
 * after they began (docs/DESIGN.md, "Background commands").
 *
 * The Mac keeps the process, its log and its exit code; Jarvis keeps only
 * what its alert and the person's list need: whose it is, which Mac, the
 * command, when, and how it ended. When it ends, the Mac says so by its own
 * request (routes/computer.ts), taken once, only from that Mac, only for a
 * handle that waits on it. How many run at once, and the same command twice,
 * are the Mac's to refuse: only it knows what is still running, and a copy
 * here would refuse wrongly after a report that was lost.
 *
 * The alert is written here, by code: the command, the Mac, how it ended and
 * how long it ran. Never what it printed, which stays on the Mac and is read
 * only by a poll in a turn of the person's own.
 */

/** A handle: also the name of its log and exit files on the Mac, so nothing but these characters. */
export const HANDLE = /^c[0-9a-f]{12}$/;
export const handleOf = (): string => "c" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);

/** How long one is kept after it began, and how many of a person's at most. */
export const KEEP_MS = 7 * 86_400_000;
export const MAX_KEPT = 50;
/** The most of a command kept, and said in its alert. */
const TEXT_MAX = 300;
const ALERT_TEXT_MAX = 120;

export type EndHow = "exit" | "stopped" | "asked" | "cap" | "lost";
export const END_HOWS: readonly EndHow[] = ["exit", "stopped", "asked", "cap", "lost"];

export interface MacCommand {
  id: string;
  person: string;
  /** deviceWho of the Mac it went to: only that Mac may say it ended. */
  who: string;
  /** The Mac's name, for the alert and the list. */
  name: string;
  text: string;
  at: number;
  /** The Mac said it started it. */
  confirmed: boolean;
  end?: { at: number; how: EndHow; code: number | null; ms: number };
}

/** How one ended, as the Mac reports it. */
export type MacCommandEnd = Omit<NonNullable<MacCommand["end"]>, "at">;

const KEY = "maccmd:";

/** A length of time, in words. */
export function spanOf(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${h} hour${h === 1 ? "" : "s"}${rest ? ` ${rest} minute${rest === 1 ? "" : "s"}` : ""}`;
}

/** How it ended, in words: "finished", "failed with exit code 2", … */
export function endSaid(end: MacCommandEnd): string {
  switch (end.how) {
    case "exit":
      return end.code === 0 ? "finished" : end.code === null ? "ended" : `failed with exit code ${end.code}`;
    case "stopped":
      return "was stopped on the Mac";
    case "asked":
      return "was stopped, as they asked";
    case "cap":
      return "reached its limits on the Mac (6 hours, or a 200 MB log) and was ended";
    case "lost":
      return "ended while the Jarvis app there was closed; how is not known";
  }
}

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The alert for one that ended, written by code, with nothing it printed; none for one stopped in the person's own turn, where they were told. */
export function endAlert(c: MacCommand, now: number): Alert | null {
  if (!c.end || c.end.how === "asked") return null;
  return makeAlert({ title: c.name, text: `“${cut(c.text, ALERT_TEXT_MAX)}” ${endSaid(c.end)}, after ${spanOf(c.end.ms)}.` }, "api", now, c.person);
}

export class MacCommands {
  private storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  private all(): Promise<Map<string, MacCommand>> {
    return this.storage.list<MacCommand>({ prefix: KEY });
  }

  /** A person's, newest first, after those past KEEP_MS or MAX_KEPT are dropped. */
  private async pruned(person: string, now: number): Promise<MacCommand[]> {
    const theirs = [...(await this.all()).values()].filter((c) => c.person === person).sort((a, b) => b.at - a.at);
    const keep: MacCommand[] = [];
    for (const c of theirs) {
      if (keep.length < MAX_KEPT && now - c.at < KEEP_MS) keep.push(c);
      else await this.storage.delete(KEY + c.id);
    }
    return keep;
  }

  /** Kept before the Mac is asked, so a quick command's report finds it. */
  async begin(person: string, who: string, name: string, text: string, now: number): Promise<MacCommand> {
    await this.pruned(person, now);
    const c: MacCommand = { id: handleOf(), person, who, name, text: text.slice(0, TEXT_MAX), at: now, confirmed: false };
    await this.storage.put(KEY + c.id, c);
    return c;
  }

  /**
   * What the Mac said to starting it: its handle, or what to say. Dropped
   * when it surely did not start (not sent, too old, or refused: its words);
   * kept unconfirmed when it was sent but no answer came in time ("late",
   * lib/computer.ts), since it may have started it and its report will still
   * find it. An end already reported is kept as it is.
   */
  async started(id: string, r: ComputerResult): Promise<{ handle: string } | string> {
    const c = await this.storage.get<MacCommand>(KEY + id);
    if (!c) return "It is no longer kept here.";
    if (c.end) return { handle: id };
    if (r === "late") return `${c.name} did not say it started it; it may have, so it is kept as ${id}, and they will be told if it ends.`;
    if (r === "offline" || r === "old" || !r.ok) {
      await this.storage.delete(KEY + id);
      return r === "old" ? "old" : r === "offline" ? `${c.name} did not answer: it may have just gone to sleep, or lost its connection.` : r.text.slice(0, 300);
    }
    await this.storage.put(KEY + id, { ...c, confirmed: true });
    return { handle: id };
  }

  mine(person: string, now: number): Promise<MacCommand[]> {
    return this.pruned(person, now);
  }

  /** That Mac's report of how it ended: the record, once, only while it waits on one; null otherwise. */
  async ended(who: string, id: string, report: MacCommandEnd, now: number): Promise<MacCommand | null> {
    const c = await this.storage.get<MacCommand>(KEY + id);
    if (!c || c.who !== who || c.end) return null;
    const done: MacCommand = { ...c, end: { at: now, how: report.how, code: report.code, ms: report.ms } };
    await this.storage.put(KEY + id, done);
    return done;
  }

  /** A Mac revoked: what it was running is no longer waited on. */
  async forgetMac(who: string): Promise<void> {
    for (const c of (await this.all()).values()) if (c.who === who) await this.storage.delete(KEY + c.id);
  }

  /** Someone left the family. */
  async forget(person: string): Promise<void> {
    for (const c of (await this.all()).values()) if (c.person === person) await this.storage.delete(KEY + c.id);
  }
}
