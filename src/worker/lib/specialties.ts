import type { Storage } from "./state-host.ts";
import { tokenise } from "./memory.ts";
import { fenced } from "./quote.ts";

/**
 * Specialties, as Hark calls them: a way of doing something for the user, to
 * be done the same way next time ("pre-cool the car for the drive home":
 * check the calendar, then the traffic, then set the climate ten minutes
 * before leaving). Jarvis learns them by itself from what is said and done
 * (lib/learning.ts), and makes them better when one proves wrong; a person
 * writes or changes one in Memory → Specialties. Offered to the router when a
 * question names one or plainly matches it (lib/router.ts), as a procedure to
 * follow only if it fits. By words, not meaning: no model call per question.
 * Every other question of a person's own is given their names and what each is
 * for (specialtyIndex), as Hermes lists its skills, to read one whole with
 * specialty_read when it fits.
 *
 * Each person's own, under one key; gone when they leave (state.ts).
 */

/** As many as anyone keeps: Jarvis learning by itself only changes those it has, past it (lib/learning.ts). */
export const MAX_SPECIALTIES = 100;
const MAX_NAME = 60;
const MAX_WHY = 300;

export interface Specialty {
  id: string;
  name: string;
  /** What asking for it sounds like: a few phrases. */
  when: string[];
  steps: string[];
  why?: string;
  /** Its words, for matching a question (lib/memory.ts tokenise). */
  keys: string[];
  createdAt: number;
  updatedAt: number;
}

const key = (person: string) => `specialties:${person}`;
/** A name as compared: its letters and digits, in any script. */
export const nameOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** One line, as compared for what was said. */
const plain = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Whether `part` is in `words`: as whole words, compared as names are, and
 * every character of it theirs, so nothing rides along unseen (Unicode tag
 * characters can spell hidden text after a word they did say).
 */
export function saidIn(words: string, part: string): boolean {
  const p = nameOf(part);
  return !!p && ` ${nameOf(words)} `.includes(` ${p} `) && plain(words).includes(plain(part));
}

/** Whether a text names one: a name of one word, a word like any other, only where it stands in quotes. `name`, as nameOf has it. */
export function names(text: string, name: string): boolean {
  if (!name) return false;
  if (name.includes(" ")) return ` ${nameOf(text)} `.includes(` ${name} `);
  return [...text.matchAll(/["“”«»]([^"“”«»\n]{1,80})["“”«»]/g)].some((m) => nameOf(m[1]!) === name);
}

export class Specialties {
  private storage: Storage;
  constructor(storage: Storage) {
    this.storage = storage;
  }

  async of(person: string): Promise<Specialty[]> {
    return (await this.storage.get<Specialty[]>(key(person))) ?? [];
  }

  /**
   * Kept as it is given: what may be in it is its caller's to have checked
   * (lib/specialty-more.ts: what a person wrote themselves, or Jarvis learned).
   * The one of that id, or of that name, is changed; with neither, a new one.
   * `fresh`: only a new one will do. `byName`: a question asks for it by its
   * name alone, what it says it is for being someone else's words.
   */
  async keep(person: string, input: { id?: string; fresh?: boolean; name: string; when: string[]; steps: string[]; why?: string; byName?: boolean }, now: number): Promise<Specialty | string> {
    const all = await this.of(person);
    const named = input.name.slice(0, MAX_NAME).trim();
    if (!nameOf(named)) return "its name needs a letter or a digit";
    const alike = all.find((s) => nameOf(s.name) === nameOf(named));
    const same = input.id ? all.find((s) => s.id === input.id) : alike;
    if (input.id && !same) return "it is not kept any more";
    if (alike && (alike !== same || input.fresh)) return `another is called "${alike.name}" already`;
    if (!same && all.length >= MAX_SPECIALTIES) return `that is ${MAX_SPECIALTIES} already: forget one first`;
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const s: Specialty = {
      id: same?.id ?? "s" + [...bytes].map((b) => ALPHABET[b % 32]).join(""),
      name: named,
      when: input.when,
      steps: input.steps,
      ...(input.why ? { why: input.why.slice(0, MAX_WHY) } : {}),
      keys: [...new Set(tokenise(input.byName ? named : `${named} ${input.when.join(" ")}`))],
      createdAt: same?.createdAt ?? now,
      updatedAt: now,
    };
    await this.storage.put(key(person), same ? all.map((x) => (x.id === same.id ? s : x)) : [...all, s]);
    return s;
  }

  /** One put away (lib/curator.ts), back as it was: not past the most there may be, nor over another of its name. */
  async restore(person: string, s: Specialty): Promise<Specialty | string> {
    const all = await this.of(person);
    if (all.length >= MAX_SPECIALTIES) return `that is ${MAX_SPECIALTIES} already: forget one first`;
    const alike = all.find((x) => nameOf(x.name) === nameOf(s.name));
    if (alike) return `another is called "${alike.name}" now`;
    await this.storage.put(key(person), [...all, s]);
    return s;
  }

  /** Forgotten, by its id or its name: whether there was one. */
  async forget(person: string, which: string): Promise<boolean> {
    const all = await this.of(person);
    const name = nameOf(which);
    const keep = all.filter((s) => s.id !== which && (!name || nameOf(s.name) !== name));
    if (keep.length === all.length) return false;
    await this.storage.put(key(person), keep);
    return true;
  }

  /** The one whose whole name is in one of `texts`: by name alone, where nothing less would do (tools/jobs.ts start_job). The longest, where one name is in another. */
  async named(person: string, texts: readonly string[]): Promise<Specialty | null> {
    return (await this.of(person)).filter((s) => texts.some((t) => names(t, nameOf(s.name)))).sort((a, b) => nameOf(b.name).length - nameOf(a.name).length)[0] ?? null;
  }

  /**
   * The one a question asks for: named in it ("run my Monday report"), or
   * sharing at least two words with its name and phrases. Otherwise none: a
   * procedure followed for the wrong question is worse than none. One with no
   * steps is a background job's to read: named as it must be for one.
   */
  async match(person: string, ask: string): Promise<Specialty | null> {
    const all = await this.of(person);
    if (!all.length) return null;
    const asked = ` ${nameOf(ask)} `;
    const words = new Set(tokenise(ask));
    let best: { s: Specialty; n: number } | null = null;
    for (const s of all) {
      const name = nameOf(s.name);
      const named = !!name && (s.steps.length ? asked.includes(` ${name} `) : names(ask, name));
      const n = (named ? 100 : 0) + (s.steps.length ? s.keys.filter((k) => words.has(k)).length : 0);
      if ((named || n >= 2) && (!best || n > best.n)) best = { s, n };
    }
    return best?.s ?? null;
  }

  async clear(person: string): Promise<void> {
    await this.storage.delete(key(person));
    // What answers once offered to save, before Jarvis learned by itself: gone with them too.
    await this.storage.delete(`specialty-offer:${person}`);
    await this.storage.delete(`specialty-offer-said:${person}`);
  }
}

/**
 * How the router is given it: to follow only if it fits, with the tools it
 * has now. A user message, never an instruction, as the profile is
 * (lib/router.ts). One Jarvis learned by itself (`learned`, lib/learning.ts)
 * is said to be that: nobody approved it. `more`: it holds more than its
 * steps (lib/specialty-more.ts), which only a background job reads; `whole`,
 * all of it, between its marks, for a routine that names it.
 */
export function specialtyBlock(s: Specialty, more = false, whole?: string, learned = false): string {
  if (whole) return `This names a specialty the user saved. Follow it only as far as it fits, using only the tools you have now.\n${whole}`;
  return (
    (learned ? `A WAY JARVIS LEARNED BY ITSELF FROM EARLIER WORK, NOT APPROVED BY THE USER: "${s.name}"\n` : `A SPECIALTY THE USER SAVED AND APPROVED: "${s.name}"\n`) +
    "Follow it only if it fits this request, using only the tools you have now; if it does not fit, ignore it.\n" +
    s.steps.map((step, i) => `${i + 1}. ${step}`).join("\n") +
    (s.why ? `\nWhy: ${s.why}` : "") +
    (more ? `\nThere is more to it: read it whole with specialty_read before you follow it, or start a background job whose brief says to use "${s.name}".` : "")
  );
}

/** At most this much of a question is the list of a person's ways: a name and a line each, as Hermes's index of skills. */
export const INDEX_MAX = 1_000;

/**
 * The names of a person's ways and what each is for, for a question of their
 * own (lib/router.ts): one to read whole with specialty_read when it fits. A
 * user message between marks, as data: a name may be someone else's words (an
 * import) or Jarvis's (one it learned, marked so). Empty when there are none.
 */
export function specialtyIndex(ways: readonly { name: string; when: readonly string[]; learned: boolean }[]): string {
  const lines: string[] = [];
  let used = 0;
  for (const w of ways) {
    const line = `- ${w.name}${w.learned ? " (learned by Jarvis)" : ""}${w.when.length ? `: ${w.when.join("; ").slice(0, 100)}` : ""}`;
    if (used + line.length > INDEX_MAX) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length
    ? `The user's specialties, ways of doing things for them, by name and what each is for. When one fits what they ask, read it whole with specialty_read first; leave the rest.\n${fenced("specialties", "NAMES AND WHAT THEY ARE FOR", lines.join("\n"))}`
    : "";
}
