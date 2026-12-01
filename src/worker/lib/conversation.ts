import type { Storage } from "./state-host.ts";
import type { Alert } from "./alerts.ts";
import { tidy } from "./quote.ts";
import { PAGE_ID } from "./pages.ts";
import { asked, HOLD_MS, Transcript, type Sql } from "./transcript.ts";
import { dayBegins } from "./routines.ts";

/**
 * Each person's conversation with Jarvis, kept so it is still there when the
 * app opens again, as Hark's chat is: what they typed or said aloud (Live and
 * push-to-talk) and Jarvis's answers, which the app sends as each is
 * finished (src/app/conversation.ts), and what their alerts said (routines,
 * jobs, reminders, the house), put here as each is delivered (lib/alerts.ts).
 *
 * Kept a year, as rows with a full-text index (lib/transcript.ts), then gone.
 * Chat shows the last 200 of the past 30 days; Clear chat starts it again
 * empty on every screen of theirs, and what was said before is still found
 * by look_back and Search for its year. Memory → Forget chat history deletes
 * it all.
 *
 * Kept is not what the model reads: a question goes with only the last
 * twenty turns of the past three hours (src/app/history.ts), so a long chat
 * costs no more to ask in than a short one. Older parts are read back only
 * when the person refers to them, by the look_back tool
 * (tools/conversation.ts); what lasts longer than a year is memory's.
 */

export interface Said {
  /** Made by the screen that said it, so a question can point at the answer it replies to; a routine's is its alert's. */
  id: string;
  at: number;
  role: "user" | "assistant";
  text: string;
  /** What was attached to a question, by name: the files themselves are kept nowhere (src/app/attach.ts). */
  files?: string[];
  /** The answer a question replied to (src/app/reply.ts). */
  replyTo?: string;
  /** The routine that said it: its id, to open it, and its name. Only the server says this. */
  routine?: { id: string; name: string };
  /** A look around's (lib/notice.ts): answered with Not now or Less of this. Only the server says this. */
  look?: true;
  /** The background job it is the result of: its id, to open it in Jobs, and its alert's title. Only the server says this. */
  job?: { id: string; name: string };
  /** The files that job made, to save (lib/workshop.ts). Only the server says this. */
  made?: { n: number; name: string; size: number }[];
  /** What a background job asks, which is not its result (lib/jobs.ts askAlert): the job and the question, to answer it. Only the server says this. */
  ask?: { job: string; id: string };
  /** Any other alert that said it (lib/alerts.ts): where it came from and its title, read as "Title: text". Only the server says this. */
  alert?: { source: Alert["source"]; title: string };
  /**
   * The skill that said it (lib/skills.ts), as its alert carried it: shown under its name. Or a bot's question
   * through its own address (`asked`), and Jarvis's answer to it (`answered`): skillExchangeSaid. Only the server says this.
   */
  skill?: { id: string; name: string; about?: string; asked?: true; answered?: true };
  /** An answer's cited pages, drawn as cards under it (src/app/ui/rich.ts). */
  links?: { url: string; title: string }[];
  /** A page the answer made (lib/pages.ts), drawn as a card under it (src/app/pageCard.ts). */
  page?: { id: string; title: string };
  /** What the job it is the result of proposed (lib/proposals.ts): their cards, drawn under it. Only the server says this. */
  proposals?: string[];
  /** What Jarvis learned by itself, said quietly (lib/learning.ts): shown, never read back to the model as its words. Only the server says this. */
  learned?: true;
}

export const KEEP = 200;
export const KEEP_MS = 30 * 24 * 3_600_000;
/** As much of one message as is kept: what the router is given of one turn (lib/history.ts). */
export const MAX_TEXT = 4000;
/** As much as Chat is sent at once (Conversation.list): the newest, within this many characters. */
export const MAX_CHARS = 400_000;
/** At most this many in one request: a question and its answer, or a few rows spoken. */
export const MAX_POSTED = 10;
const MAX_FILES = 4;
const MAX_NAME = 120;
const MAX_LINKS = 6;
const MAX_URL = 500;
const ID = /^[A-Za-z0-9_-]{6,64}$/;

/** An answer's links as a screen sent them: web pages over https only, each title tidied. */
function linksOf(raw: unknown): { url: string; title: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { url: string; title: string }[] = [];
  for (const l of raw.slice(0, MAX_LINKS)) {
    const { url, title } = (l && typeof l === "object" ? l : {}) as { url?: unknown; title?: unknown };
    if (typeof url !== "string" || url.length > MAX_URL) continue;
    try {
      if (new URL(url).protocol === "https:") out.push({ url, title: typeof title === "string" ? tidy(title).slice(0, MAX_NAME) : "" });
    } catch {
      // not an address: left out
    }
  }
  return out;
}

/** The one record each person's conversation was before it was rows: copied in once (Conversation.ready). */
const key = (person: string) => `conversation:${person}`;

/** One message a screen sent, made safe to keep, at `at`; null when it is not one. */
export function asSaid(raw: unknown, at: number): Said | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID.test(r.id) || (r.role !== "user" && r.role !== "assistant") || typeof r.text !== "string") return null;
  const files = Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === "string" && !!f.trim()).slice(0, MAX_FILES).map((f) => f.trim().slice(0, MAX_NAME)) : [];
  const text = r.text.trim().slice(0, MAX_TEXT);
  // A question may be only what was attached to it.
  if (!text && !files.length) return null;
  const links = r.role === "assistant" ? linksOf(r.links) : [];
  const p = r.page && typeof r.page === "object" ? (r.page as { id?: unknown; title?: unknown }) : null;
  const page = r.role === "assistant" && typeof p?.id === "string" && PAGE_ID.test(p.id) && typeof p.title === "string" ? { id: p.id, title: tidy(p.title).slice(0, MAX_NAME) } : null;
  return {
    id: r.id,
    at,
    role: r.role,
    text,
    ...(files.length && r.role === "user" ? { files } : {}),
    ...(typeof r.replyTo === "string" && ID.test(r.replyTo) && r.role === "user" ? { replyTo: r.replyTo } : {}),
    ...(links.length ? { links } : {}),
    ...(page ? { page } : {}),
  };
}

/**
 * A question asked on glasses through the Even app ("Hey Even",
 * routes/v1.ts) and its answer, as kept in the person's conversation: Chat
 * shows them, and what is said next on any screen of theirs follows on. Both
 * ids grow from `id`, one made for the exchange.
 */
export function exchangeSaid(id: string, asked: string, answered: string, at: number): Said[] {
  return [asSaid({ id: `${id}_q`, role: "user", text: asked }, at), asSaid({ id: `${id}_a`, role: "assistant", text: answered }, at)].filter(
    (s): s is Said => !!s,
  );
}

/**
 * A skill's bot asking Jarvis through its own address (routes/skills.ts
 * handleBot), and Jarvis's answer, kept in the person's conversation: its
 * question under its name, never as the person's, and the answer marked as
 * to it. Neither is a reply to the person (answeredSince).
 */
export function skillExchangeSaid(id: string, skill: { id: string; name: string }, asked: string, answered: string, at: number): Said[] {
  const q = asSaid({ id: `${id}_q`, role: "assistant", text: asked }, at);
  const a = asSaid({ id: `${id}_a`, role: "assistant", text: answered }, at);
  return [
    ...(q ? [{ ...q, alert: { source: "api" as const, title: `${skill.name} asked` }, skill: { id: skill.id, name: skill.name, asked: true as const } }] : []),
    ...(a ? [{ ...a, skill: { id: skill.id, name: skill.name, answered: true as const } }] : []),
  ];
}

/**
 * What Jarvis made of a bot's message of its own (lib/bot-read.ts), kept under it: Jarvis's words, drawn and
 * read as its answer to a bot is (skillExchangeSaid), so neither shows it as the bot's.
 */
export function botNoteSaid(alertId: string, skill: { id: string; name: string }, text: string, at: number): Said | null {
  const s = asSaid({ id: `${alertId}_n`, role: "assistant", text }, at);
  return s && { ...s, skill: { id: skill.id, name: skill.name, answered: true } };
}

/**
 * What Jarvis learned by itself (lib/learning.ts), or that someone shared a
 * specialty with them (lib/specialty-share.ts), as a quiet row in their
 * Chat: under "Learned" or `title`, as a note's alert is (so a screen that does not know
 * it still shows it), never pushed, never read back to the model.
 */
export function learnedSaid(text: string, at: number, title = "Learned"): Said {
  const id = `l_${at.toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36)}`;
  return { id, at, role: "assistant", text: text.slice(0, MAX_TEXT), alert: { source: "note", title }, learned: true };
}

/** What one message takes of the person's MAX_CHARS: its words, and its links. */
const size = (s: Said) => s.text.length + (s.links ?? []).reduce((n, l) => n + l.url.length + l.title.length, 0);

/** The log as Chat is sent it: the newest KEEP of the past KEEP_MS, within MAX_CHARS. */
export function trimmed(log: readonly Said[], now: number): Said[] {
  const kept = log.filter((s) => now - s.at <= KEEP_MS).slice(-KEEP);
  let chars = kept.reduce((n, s) => n + size(s), 0);
  while (chars > MAX_CHARS) chars -= size(kept.shift()!);
  return kept;
}

/**
 * What an alert said (lib/alerts.ts deliver), as kept in its person's
 * conversation: a routine's under the routine's name, a job's result under
 * its job, anything else under where it came from and its title. Its id is
 * the alert's, so one delivered again (held for quiet hours, then released)
 * is kept once. A family message (lib/chat.ts) is kept too, so it can be
 * answered by voice (tools/family.ts pass_on). Null for Settings → Test,
 * which is nobody's conversation.
 */
export function alertSaid(a: Pick<Alert, "id" | "at" | "title" | "text" | "source" | "routine" | "look" | "job" | "made" | "ask" | "proposals" | "skill">): Said | null {
  if (a.source === "test") return null;
  // What it proposed, by id, drawn as cards under it (lib/proposals.ts).
  const proposals = (a.proposals ?? []).map((p) => p.id);
  const from = a.routine ? { routine: { id: a.routine, name: a.title } } : a.job ? { job: { id: a.job, name: a.title } } : { alert: { source: a.source, title: a.title } };
  // A skill's keeps its alert too, so a screen that does not know skills shows it as "Name: text"; a job's question the same.
  return { id: a.id, at: a.at, role: "assistant", text: a.text.slice(0, MAX_TEXT), ...from, ...(a.job && a.made ? { made: a.made } : {}), ...(a.ask ? { ask: a.ask } : {}), ...(a.routine && a.look ? { look: true as const } : {}), ...(a.skill ? { skill: a.skill } : {}), ...(proposals.length ? { proposals } : {}) };
}

/**
 * Whether Jarvis said something of its own (not an alert's, a routine's, a
 * job's or a skill's) at or after `since`: its reply to a question asked then.
 */
export function answeredSince(log: readonly Said[], since: number): boolean {
  return log.some((s) => s.role === "assistant" && s.at >= since && !s.alert && !s.routine && !s.job && !s.skill);
}

/** How long the same alert again is a repeat, not news: a door unlocked twice in a few minutes. */
export const REPEAT_MS = 15 * 60_000;

/** The name an alert's row is kept under, or null for a row nobody's alert said. */
const fromOf = (s: Said): string | null => s.alert?.title ?? s.routine?.name ?? s.job?.name ?? null;

/**
 * Whether an alert's row says again what one said a moment ago, with nothing
 * from the person since: the same words under the same name, within
 * REPEAT_MS. Their reply in between makes it news again.
 */
export function repeats(log: readonly Said[], s: Said): boolean {
  const from = fromOf(s);
  for (let i = log.length - 1; i >= 0; i--) {
    const o = log[i]!;
    if (o.role === "user" || s.at - o.at > REPEAT_MS) return false;
    if (from !== null && fromOf(o) === from && o.text === s.text) return true;
  }
  return false;
}

/** As much as a look back returns: enough to answer from, not the year. */
export const FOUND = 12;
const FOUND_TEXT = 600;
/** Read around a message: this many before it, and after. */
export const AROUND = 5;

const cut = (s: Said): Said => (s.text.length > FOUND_TEXT ? { ...s, text: `${s.text.slice(0, FOUND_TEXT)}…` } : s);

/** Days a look back may be limited to, as YYYY-MM-DD in the family's time zone. */
export interface Days {
  from: string | null;
  to: string | null;
}

/** When a YYYY-MM-DD day begins in a time zone, and (`after`) when the one after it does. */
function begins(day: string, timeZone: string, after = false): number {
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, mo - 1, d + (after ? 1 : 0)));
  return dayBegins(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), timeZone);
}

/** The times the days asked for run between, in the family's time zone: from the first's start to the last's end. */
function bounds(days: Days, timeZone: string, now: number): [number, number] {
  return [days.from ? begins(days.from, timeZone) : now - HOLD_MS, days.to ? begins(days.to, timeZone, true) : Number.MAX_SAFE_INTEGER];
}

const movedKey = (person: string) => `conversation-moved:${person}`;
/** When they last pressed Clear chat: Chat shows what was said after it; look_back and Search still find what came before. */
const clearedKey = (person: string) => `conversation-cleared:${person}`;

export class Conversation {
  private storage: Storage;
  private rows: Transcript;
  private moved = new Set<string>();

  constructor(storage: Storage, sql: Sql) {
    this.storage = storage;
    this.rows = new Transcript(sql);
  }

  /** The record a person's conversation was (`key`), copied into the rows the first time theirs is touched, then deleted: the rows keep it a year. */
  private async ready(person: string, now: number): Promise<void> {
    if (this.moved.has(person)) return;
    if (!(await this.storage.get<boolean>(movedKey(person)))) {
      const old = (await this.storage.get<Said[]>(key(person))) ?? [];
      if (old.length) this.rows.add(person, old, now);
      await this.storage.put(movedKey(person), true);
      await this.storage.delete(key(person));
    }
    this.moved.add(person);
  }

  /** What Chat shows from: the past KEEP_MS, after Clear chat. */
  private async shownFrom(person: string, now: number): Promise<number> {
    const cleared = (await this.storage.get<number>(clearedKey(person))) ?? 0;
    return Math.max(now - KEEP_MS, cleared + 1);
  }

  /** A person's conversation as Chat shows it, oldest first: the newest KEEP of the past KEEP_MS, since Clear chat. */
  async list(person: string, now: number): Promise<Said[]> {
    await this.ready(person, now);
    return trimmed(this.rows.recent(person, await this.shownFrom(person, now), KEEP).map((r) => r.s), now);
  }

  /** Messages said, kept after the rest; one kept already (sent again) is not kept twice. How many were new. */
  async add(person: string, said: Said[], now: number): Promise<number> {
    await this.ready(person, now);
    return this.rows.add(person, said, now);
  }

  /** Whether Jarvis has replied to them since `since` (answeredSince). */
  async answeredSince(person: string, since: number, now: number): Promise<boolean> {
    return answeredSince(await this.list(person, now), since);
  }

  /** An alert's row (alertSaid), kept after the rest; false when it repeats what was just said there, and is not kept. */
  async addAlert(person: string, said: Said, now: number): Promise<boolean> {
    await this.ready(person, now);
    // Kept already: delivered again, after quiet hours.
    if (this.rows.has(person, said.id)) return true;
    const lately = this.rows.recent(person, Math.max(said.at - REPEAT_MS, await this.shownFrom(person, now)), KEEP).map((r) => r.s);
    if (repeats(lately, said)) return false;
    this.rows.add(person, [said], now);
    return true;
  }

  /**
   * What look_back finds (tools/conversation.ts): the messages with most of
   * the words asked about, or the latest when no words are given, within the
   * days asked for, each with the question it answers or the answer it got;
   * or, with `around`, that message and AROUND either side of it. Oldest
   * first, each shortened. The whole year kept, Clear chat or not.
   */
  async lookBack(person: string, words: string, days: Days, around: string | null, timeZone: string, now: number): Promise<Said[]> {
    await this.ready(person, now);
    if (around) return this.rows.around(person, around, AROUND).map((r) => cut(r.s));
    if (words.trim() && !asked(words).length) return [];
    const [from, to] = bounds(days, timeZone, now);
    const found = asked(words).length ? this.rows.find(person, words, from, to, FOUND * 3) : this.rows.between(person, from, to, FOUND * 3);
    const picked = new Map<number, Said>();
    for (const r of found) {
      if (picked.size >= FOUND) break;
      picked.set(r.n, r.s);
      const pair = this.rows.beside(person, r.n, r.s.role === "user" ? 1 : -1);
      if (pair && pair.s.role !== r.s.role) picked.set(pair.n, pair.s);
    }
    return [...picked.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => cut(s));
  }

  /** What was said since `since`, the newest within what a look back reads, oldest first (lib/learning.ts). The whole year's, Clear chat or not. */
  async since(person: string, since: number, now: number): Promise<Said[]> {
    await this.ready(person, now);
    return this.rows.recent(person, since + 1, 200).map((r) => r.s);
  }

  /** How many messages of their own they have said since `since`: what counts toward learning's next look (lib/learning.ts). */
  ownSince(person: string, since: number): number {
    return this.rows.count(person, "user", since);
  }

  /** Chat's search (lib/search.ts): the year's messages with most of the words, each with how many of them it holds. */
  async search(person: string, words: string, limit: number, now: number): Promise<{ s: Said; holds: number }[]> {
    await this.ready(person, now);
    return this.rows.find(person, words, now - HOLD_MS, Number.MAX_SAFE_INTEGER, limit).map((r) => ({ s: r.s, holds: r.holds }));
  }

  /** The whole year kept, `limit` at a time after the row at `after` (routes/export.ts): each with its place, to ask for the next. */
  async page(person: string, after: number, limit: number, now: number): Promise<{ n: number; s: Said }[]> {
    await this.ready(person, now);
    return this.rows.page(person, after, limit);
  }

  /** Clear chat: Chat starts again empty on every screen of theirs; what was said is still kept, and found, for its year. */
  async clear(person: string, now: number): Promise<void> {
    await this.ready(person, now);
    await this.storage.put(clearedKey(person), now);
  }

  /** All of it gone: Memory → Forget chat history, or as they leave the family. */
  async forget(person: string): Promise<void> {
    this.rows.forget(person);
    await this.storage.delete(key(person));
    await this.storage.delete(clearedKey(person));
    // Marked moved, so the record just deleted is never looked for again.
    await this.storage.put(movedKey(person), true);
    this.moved.add(person);
  }

  /** How much is kept, for everyone (Settings → Usage). */
  size(): { messages: number; bytes: number } {
    return this.rows.size();
  }
}
