import type { Storage } from "./state-host.ts";
import { nameOf, type Specialty } from "./specialties.ts";
import type { More, SpecialtyMore } from "./specialty-more.ts";
import { sha256Hex } from "./devices.ts";
import { strangers } from "./memory-guard.ts";
import { looksIn } from "./skill-scan.ts";

/**
 * A change Jarvis suggests to a specialty (lib/learning.ts), held for its
 * person to read and keep: to one of their own ways, or to one that uses
 * their Mac. Never kept by itself, and given to nothing (no question, job,
 * routine, specialty_read, list of names or share) until it is kept.
 *
 * It is a patch, not a whole way: steps added or put right by their place,
 * lines of when to use it and lines of notes added. Nothing is ever taken
 * out, and its name and why are never changed, so keeping it cannot cut a
 * long skill short. What code finds in it is shown with it (flagsOf), and
 * keeping it is bound to the way as it was when it was suggested and to the
 * suggestion as it was shown (keep). The way as it was before the first one
 * was kept stays to put back (SpecialtyMore.pinFirst).
 */

export interface DraftPatch {
  /** `at`: the place of the step it puts right; null, added at the end. */
  steps: { at: number | null; text: string }[];
  when: string[];
  notes: string[];
}

export interface DraftFlag {
  kind: "identifier" | "destructive" | "unseen" | "when" | "scan";
  text: string;
}

export interface SpecialtyDraft {
  id: string;
  /** The way it changes; null for a new one. */
  target: string | null;
  name: string;
  /** Of the way as it was when it was suggested (baseOf); empty for a new one. */
  baseHash: string;
  patch: DraftPatch;
  /** Whether keeping it needs the Mac's scope: it names the Mac, or carries a command. */
  held: boolean;
  flags: DraftFlag[];
  /** Of the suggestion itself: what Keep is bound to, as it was shown. */
  draftHash: string;
  at: number;
}

/** One as the list shows it. */
export interface DraftListed {
  id: string;
  target: string | null;
  name: string;
  held: boolean;
  flags: number;
  at: number;
}

/** The way as it is, whole, beside the suggestion. */
export interface DraftWay {
  name: string;
  when: string[];
  steps: string[];
  why?: string;
  text: string;
  source: More["source"];
}

export const MAX_DRAFTS = 10;
/** One nobody answered goes after two weeks. */
export const DRAFT_MS = 14 * 86_400_000;
export const DRAFT_GONE = "that suggestion is no longer there";
export const DRAFT_STALE = "it changed since Jarvis suggested this";
export const DRAFT_CHANGED = "Jarvis changed this suggestion since you opened it: read it again";
export const NEEDS_COMPUTER = "this one uses your Mac or carries a command: keeping it needs the Mac permission";

const draftsKey = (person: string) => `specialtydrafts:${person}`;

/** The way as it is, to bind a suggestion to: what it says, and whose it is. */
export function baseOf(w: { specialty: Specialty; more: More }): Promise<string> {
  const s = w.specialty;
  return sha256Hex(JSON.stringify([s.name, s.when, s.steps, s.why ?? "", w.more.text ?? "", w.more.source]));
}

const notesLines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
const fence = (l: string) => l.startsWith("```");

/**
 * What a suggestion adds to a way (or to none, for a new one): steps it does
 * not have, each in the place of one the suggestion no longer has or at the
 * end; lines of when and of notes it does not have. A block of code keeps its
 * fences around the lines new in it. Null when it adds nothing.
 */
export function patchOf(target: { when: readonly string[]; steps: readonly string[]; notes: string } | null, op: { when: readonly string[]; steps: readonly string[]; notes: string | null }): DraftPatch | null {
  const had = target ?? { when: [], steps: [], notes: "" };
  const steps = op.steps.flatMap((text, i) => (had.steps.includes(text) ? [] : [{ at: i < had.steps.length && !op.steps.includes(had.steps[i]!) ? i : null, text }]));
  const when = [...new Set(op.when.filter((w) => !had.when.includes(w)))];
  const known = new Set(notesLines(had.notes));
  const notes: string[] = [];
  let block: string[] | null = null;
  for (const l of notesLines(op.notes ?? "")) {
    if (fence(l)) {
      if (block === null) block = [l];
      else {
        if (block.length > 1) notes.push(...block, l);
        block = null;
      }
    } else if (!known.has(l) && !notes.includes(l)) (block ?? notes).push(l);
  }
  if (block && block.length > 1) notes.push(...block, "```");
  return steps.length || when.length || notes.length ? { steps, when, notes } : null;
}

/** The way with a suggestion applied: steps put right or added, when and notes lines added; never shorter. */
export function applyPatch(w: { specialty: Specialty; more: More } | null, name: string, patch: DraftPatch): { name: string; when: string[]; steps: string[]; why: string; text: string } {
  const steps = [...(w?.specialty.steps ?? [])];
  for (const p of patch.steps) if (p.at !== null) steps[p.at] = p.text;
  const had = w?.more.text ?? "";
  const added = patch.notes.join("\n");
  return {
    name: w?.specialty.name ?? name,
    when: [...(w?.specialty.when ?? []), ...patch.when],
    steps: [...steps, ...patch.steps.filter((p) => p.at === null).map((p) => p.text)],
    why: w?.specialty.why ?? "",
    text: had && added ? `${had}\n\n${added}` : had || added,
  };
}

/** The commands it carries, part by part, so a fence in one part never spans into another: not a tool's own name (`computer`). */
export const commandsOf = (patch: DraftPatch, toolNames: ReadonlySet<string>) =>
  [...patch.steps.map((s) => s.text), ...patch.when, patch.notes.join("\n")].flatMap(commandLines).filter((c) => !toolNames.has(c));

/** Its words, one line each: its steps, its lines of when, its notes. */
export const addedText = (patch: DraftPatch) => [...patch.steps.map((s) => s.text), ...patch.when, ...patch.notes].join("\n");

/** The commands in a text: what is in `code`, and each line of a fenced block. */
export function commandLines(text: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (fence(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      if (line.trim()) out.push(line.trim());
      continue;
    }
    for (const m of line.matchAll(/`([^`\n]+)`/g)) if (m[1]!.trim()) out.push(m[1]!.trim());
  }
  return out;
}

/** What deletes, stops or replaces where it runs; and what runs code it does not show. */
const RISKY: { re: RegExp; what: string }[] = [
  { re: /\brm\s+(-\S+\s+)*(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/, what: "deletes a folder and all in it" },
  { re: /\bprune\b|--volumes\b|\bdown\s+-[a-zA-Z]*v/, what: "deletes what is not in use, or a container's data" },
  { re: /\bdocker\s+((container|image|volume)\s+)?(rm|rmi)\b/, what: "deletes containers, images or their data" },
  { re: /\b(reboot|shutdown|poweroff)\b/, what: "restarts or switches off a machine" },
  { re: /\b(update-package|synopkg|synoupgrade|dsm)\b/i, what: "updates or changes a system's software" },
  { re: /\bmkfs(\.\w+)?\b|\bdd\s[^\n]*\bif=/, what: "overwrites a disk" },
  { re: /\bbase64\s+(-d|-D|--decode)\b|\bb64decode\b|\bexec\s*\(|\beval\s|\bsh\s+-s\b|\|\s*(sudo\s+)?(ba|z)?sh\b/, what: "runs code it does not show" },
];

const shown = (s: string) => `“${s.length > 160 ? `${s.slice(0, 160)}…` : s}”`;

/**
 * What code finds in a suggestion, for its person to read before they keep
 * it: addresses and numbers new to the way, commands that delete, stop or
 * hide what they run, commands never seen run whole (`ran`: those that did,
 * byte for byte), lines of when that make it used for more, and what a
 * skill's scan notes that the way did not have.
 */
export function flagsOf(patch: DraftPatch, targetText: string, own: string, ran: ReadonlySet<string>, toolNames: ReadonlySet<string>): DraftFlag[] {
  const added = addedText(patch);
  const flags: DraftFlag[] = [];
  for (const s of strangers(added, `${own}\n${targetText}`)) flags.push({ kind: "identifier", text: `An address or number new to this way: ${shown(s)}` });
  for (const line of added.split("\n")) for (const r of RISKY) if (r.re.test(line)) flags.push({ kind: "destructive", text: `It ${r.what}: ${shown(line.trim())}` });
  for (const c of commandsOf(patch, toolNames)) if (!ran.has(c)) flags.push({ kind: "unseen", text: `Never seen run whole: may be cut short or changed: ${shown(c)}` });
  for (const w of patch.when) flags.push({ kind: "when", text: `Used for more questions: ${shown(w)}` });
  const had = new Set(looksIn(targetText));
  for (const what of looksIn(added)) if (!had.has(what)) flags.push({ kind: "scan", text: `Read closely: it ${what}` });
  return flags;
}

export class SpecialtyDrafts {
  private storage: Storage;
  private ways: SpecialtyMore;
  constructor(storage: Storage, ways: SpecialtyMore) {
    this.storage = storage;
    this.ways = ways;
  }

  private async kept(person: string, now: number): Promise<SpecialtyDraft[]> {
    return ((await this.storage.get<SpecialtyDraft[]>(draftsKey(person))) ?? []).filter((d) => now - d.at < DRAFT_MS);
  }

  /** One for that way (a new one: by its name), or none. */
  private static same(d: SpecialtyDraft, target: string | null, name: string): boolean {
    return target ? d.target === target : d.target === null && nameOf(d.name) === nameOf(name);
  }

  /**
   * Suggested: in place of any for the same way, under the same id (so one
   * opened before is told it changed), the newest first, at most MAX_DRAFTS.
   */
  async put(person: string, d: Omit<SpecialtyDraft, "id" | "draftHash" | "at">, now: number): Promise<SpecialtyDraft> {
    const all = await this.kept(person, now);
    const was = all.find((x) => SpecialtyDrafts.same(x, d.target, d.name));
    const id = was?.id ?? `d${now.toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36)}`;
    const draftHash = await sha256Hex(JSON.stringify([d.target, d.name, d.baseHash, d.patch, d.flags, d.held]));
    const draft: SpecialtyDraft = { id, target: d.target, name: d.name, baseHash: d.baseHash, patch: d.patch, held: d.held, flags: d.flags, draftHash, at: now };
    await this.storage.put(draftsKey(person), [draft, ...all.filter((x) => x !== was)].slice(0, MAX_DRAFTS));
    return draft;
  }

  /** Those waiting, newest first, while the way each changes is kept: what each is, never what it says. */
  async list(person: string, now: number): Promise<DraftListed[]> {
    const ids = new Set((await this.ways.all(person)).map((w) => w.id));
    return (await this.kept(person, now))
      .filter((d) => d.target === null || ids.has(d.target))
      .sort((a, b) => b.at - a.at)
      .map((d) => ({ id: d.id, target: d.target, name: d.name, held: d.held, flags: d.flags.length, at: d.at }));
  }

  /** One, whole, with the way as it is now, and whether that changed since it was suggested; or why not. */
  async read(person: string, id: string, now: number): Promise<{ draft: SpecialtyDraft; way: DraftWay | null; stale: boolean } | string> {
    const draft = (await this.kept(person, now)).find((d) => d.id === id);
    if (!draft) return DRAFT_GONE;
    if (draft.target === null) return { draft, way: null, stale: false };
    const w = await this.ways.whole(person, draft.target);
    if (!w) return DRAFT_GONE;
    const s = w.specialty;
    return { draft, way: { name: s.name, when: s.when, steps: s.steps, ...(s.why ? { why: s.why } : {}), text: w.more.text ?? "", source: w.more.source }, stale: (await baseOf(w)) !== draft.baseHash };
  }

  /**
   * Kept by its person, as it was shown (`draftHash`) and onto the way as it
   * was (`baseHash`): the stored patch applied, never anything sent with it.
   * One that names the Mac or carries a command only by whoever may use it
   * (`mayComputer`). The way's source, header and files stay; one Jarvis
   * learned is theirs from then on. A new one is theirs, written. Why not, in
   * words.
   */
  async keep(person: string, id: string, baseHash: string, draftHash: string, mayComputer: boolean, now: number): Promise<Specialty | string> {
    const r = await this.read(person, id, now);
    if (typeof r === "string") return r;
    const d = r.draft;
    if (draftHash !== d.draftHash) return DRAFT_CHANGED;
    if (d.held && !mayComputer) return NEEDS_COMPUTER;
    if (baseHash !== d.baseHash || r.stale) return DRAFT_STALE;
    const w = d.target ? await this.ways.whole(person, d.target) : null;
    const s = await this.ways.save(person, { ...(d.target ? { id: d.target } : {}), ...applyPatch(w, d.name, d.patch) }, "written", false, now);
    if (typeof s === "string") return s;
    // Only once it is kept: one refused (past what a way may have) pins nothing.
    if (d.target) await this.ways.pinFirst(person, d.target);
    await this.drop(person, id);
    return s;
  }

  /** Not wanted: it goes. Whether it was there. */
  async drop(person: string, id: string): Promise<boolean> {
    const all = (await this.storage.get<SpecialtyDraft[]>(draftsKey(person))) ?? [];
    const rest = all.filter((d) => d.id !== id);
    if (rest.length === all.length) return false;
    await this.storage.put(draftsKey(person), rest);
    return true;
  }

  /** All of theirs gone (a person forgotten). */
  async clear(person: string): Promise<void> {
    await this.storage.delete(draftsKey(person));
  }
}
