import { PIN_ID, type Routine } from "./routines.ts";
import type { Storage } from "./state-host.ts";
import { deviceWho, isPersonWho, personOfWho } from "./context.ts";
import { allows, type Grant } from "./scopes.ts";
import { asQuotedData } from "./quote.ts";
import { RUN_MS, type ComputerRequest, type ComputerResult } from "./computer.ts";
import type { Device } from "./devices.ts";

/**
 * Pinned Mac commands (docs/DESIGN.md, "Pinned commands"): a person's exact
 * commands for one of their Macs, kept by their own hand, for routines to run
 * by code at a time they set, with no model.
 *
 * What is shown is what runs: the text is never trimmed or rewritten, and is
 * one line of printable ASCII, so nothing hidden (a direction-changing or
 * zero-width character, a look-alike letter, a second line) can sit in it. A
 * pin's text and Mac never change once kept: a different command is a new
 * pin, so nothing a routine runs is swapped underneath it. One that changes
 * things is not routines' until its person says so, by hand.
 *
 * A routine runs one by code (runPin): no model reads anything before the
 * Mac gets the command, so nothing a page, a mail or the command's own
 * output says can choose what runs, or when. Code writes what its person is
 * told, from how it ended; what it printed comes only quoted, under a fixed
 * label, and is never spoken.
 */

export const MAX_PINS = 20;
export const MAX_PIN_TEXT = 1000;
/** The least, the most and the usual time between two runs of one pin, in minutes. */
export const GAP_MIN = 15;
export const GAP_MAX = 1440;
export const GAP_DEFAULT = 60;
const MAX_NAME = 60;

export type PinEffect = "reads" | "changes";

export interface MacPin {
  id: string;
  name: string;
  /** The Mac's device id (lib/devices.ts), and its name when it was pinned. */
  mac: string;
  macName: string;
  text: string;
  effect: PinEffect;
  /** Whether a routine may run it. */
  routines: boolean;
  /** At most one run in this many minutes. */
  gapMin: number;
  /** Who kept it (lib/context.ts), and how: by hand in the app, or by a tap on a card. */
  by: string;
  from: "hand" | "card";
  createdAt: number;
  /** When it was last sent to its Mac. */
  lastAt?: number;
}

/** What a pin is made from: checked here, whoever sends it. */
export interface PinInput {
  mac: string;
  macName: string;
  name?: unknown;
  text: string;
  effect: unknown;
  routines?: unknown;
  gapMin?: unknown;
  from: "hand" | "card";
}

export interface PinPatch {
  name?: unknown;
  effect?: unknown;
  routines?: unknown;
  gapMin?: unknown;
}

const KEY = "macpins:";
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** The approved call that keeps a pin put to its person as a card (tools/computer.ts macPinKeep, op pin). */
export const MAC_PIN_KEEP = "mac_pin_keep";

/** What a failure alert carries of what the command printed: its end. */
const OUTPUT_MAX = 1000;
const OUTPUT_WRITER = "A COMMAND ON THEIR MAC, WHICH CAN SHOW WHAT OTHERS WROTE";

/** Why this text cannot be pinned; null when it can. Never cleaned: what is shown is what runs. */
export function pinProblem(text: string): string | null {
  if (!text.trim()) return "say the command";
  if (text.length > MAX_PIN_TEXT) return `a pinned command is at most ${MAX_PIN_TEXT.toLocaleString("en-US")} characters: put the long part in a script on the Mac`;
  if (!/^[\x20-\x7e]+$/.test(text)) return "a pinned command is one line of plain characters (printable ASCII): no new lines or tabs, and nothing hidden or direction-changing";
  return null;
}

/** A command that fetches something and runs it, said on its card: a warning, never a list of what is refused. */
const FETCH_AND_RUN = /(curl|wget)[^|]*\|\s*(ba|z)?sh|\bnc\b|base64\s+-d/;

/**
 * What a pin's card shows (tools/computer.ts op pin): the whole command
 * first, never cut; the Mac; that it is kept as changing things, so no
 * routine runs it until they say so by hand; and, if it fetches something
 * and runs it, that.
 */
export function pinCardBody(text: string, macName: string): string {
  return [
    `The command, whole, exactly as it would be kept:\n${text}`,
    `For: ${macName}`,
    "Kept as changing things: no routine runs it until you allow that, by hand, in Routines → Mac commands.",
    ...(FETCH_AND_RUN.test(text) ? ["It fetches something from the network and runs it: read it before you tap."] : []),
  ].join("\n\n");
}

const nameOf = (v: unknown, fallback: string): string =>
  ((typeof v === "string" && v.trim() ? v.trim() : fallback).replace(/[\u0000-\u001f\u007f]/g, " ")).slice(0, MAX_NAME);

function gapOf(v: unknown): number | string {
  if (v === undefined || v === null) return GAP_DEFAULT;
  return typeof v === "number" && Number.isInteger(v) && v >= GAP_MIN && v <= GAP_MAX ? v : `the time between runs is ${GAP_MIN} to ${GAP_MAX} minutes`;
}

function newPinId(): string {
  let s = "mp_";
  for (const b of crypto.getRandomValues(new Uint8Array(10))) s += ALPHABET[b & 31];
  return s;
}

export class MacPins {
  private storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  async of(person: string): Promise<MacPin[]> {
    return (await this.storage.get<MacPin[]>(KEY + person)) ?? [];
  }

  private save(person: string, pins: MacPin[]): Promise<void> {
    return this.storage.put(KEY + person, pins);
  }

  /** Kept, or why not. */
  async add(person: string, input: PinInput, by: string, now: number): Promise<MacPin | string> {
    const why = pinProblem(input.text);
    if (why) return why;
    if (input.effect !== "reads" && input.effect !== "changes") return 'say whether it only reads ("reads") or changes things ("changes")';
    if (input.routines !== undefined && input.routines !== null && typeof input.routines !== "boolean") return "routines is true or false";
    const gap = gapOf(input.gapMin);
    if (typeof gap === "string") return gap;
    const pins = await this.of(person);
    if (pins.length >= MAX_PINS) return `there are already ${MAX_PINS} pinned commands; remove one first`;
    if (pins.some((p) => p.mac === input.mac && p.text === input.text)) return "that command is already pinned for that Mac";
    const pin: MacPin = {
      id: newPinId(),
      name: nameOf(input.name, input.text),
      mac: input.mac,
      macName: input.macName,
      text: input.text,
      effect: input.effect,
      // One that changes things is not routines' until its person says so.
      routines: typeof input.routines === "boolean" ? input.routines : input.effect === "reads",
      gapMin: gap,
      by,
      from: input.from,
      createdAt: now,
    };
    await this.save(person, [...pins, pin]);
    return pin;
  }

  /** Its name, effect, whether routines may run it, and its gap; never its text or Mac. */
  async change(person: string, id: string, patch: PinPatch): Promise<MacPin | string> {
    const pins = await this.of(person);
    const pin = pins.find((p) => p.id === id);
    if (!pin) return "no such pinned command";
    const next: MacPin = { ...pin };
    if (patch.name !== undefined && patch.name !== null) next.name = nameOf(patch.name, pin.name);
    if (patch.effect !== undefined && patch.effect !== null) {
      if (patch.effect !== "reads" && patch.effect !== "changes") return 'effect is "reads" or "changes"';
      // Marked as changing things, it is not routines' again until they say so.
      if (patch.effect === "changes" && pin.effect !== "changes") next.routines = false;
      next.effect = patch.effect;
    }
    if (patch.routines !== undefined && patch.routines !== null) {
      if (typeof patch.routines !== "boolean") return "routines is true or false";
      next.routines = patch.routines;
    }
    if (patch.gapMin !== undefined && patch.gapMin !== null) {
      const gap = gapOf(patch.gapMin);
      if (typeof gap === "string") return gap;
      next.gapMin = gap;
    }
    await this.save(person, pins.map((p) => (p.id === id ? next : p)));
    return next;
  }

  /** One a routine may name: theirs, and routines' to run. */
  async forRoutine(person: string, id: string): Promise<MacPin | string> {
    const pin = (await this.of(person)).find((p) => p.id === id);
    if (!pin) return "no such pinned command of theirs";
    if (!pin.routines) return `“${pin.name}” is not one routines may run: allow it in Routines → Mac commands first`;
    return pin;
  }

  /**
   * About to be sent by a routine: marked as run before anything is sent, as
   * the Scheduler marks a routine handled before it runs, so a retry never
   * sends it twice; or why not, its gap among them.
   */
  async claim(person: string, id: string, now: number): Promise<MacPin | { gap: string } | string> {
    const pins = await this.of(person);
    const pin = pins.find((p) => p.id === id);
    if (!pin) return "that pinned command was removed";
    if (!pin.routines) return `“${pin.name}” is no longer one routines may run`;
    if (pin.lastAt !== undefined && now - pin.lastAt < pin.gapMin * 60_000) {
      return { gap: `not run: it ran ${Math.max(0, Math.round((now - pin.lastAt) / 60_000))} min ago, and runs at most every ${pin.gapMin} min` };
    }
    const next = { ...pin, lastAt: now };
    await this.save(person, pins.map((p) => (p.id === id ? next : p)));
    return next;
  }

  async remove(person: string, id: string): Promise<boolean> {
    const pins = await this.of(person);
    if (!PIN_ID.test(id) || !pins.some((p) => p.id === id)) return false;
    await this.save(person, pins.filter((p) => p.id !== id));
    return true;
  }

  /** Someone left the family. */
  async clear(person: string): Promise<void> {
    await this.storage.delete(KEY + person);
  }
}

/** What running a pinned command by a routine needs (state.ts schedulerDeps). */
export interface PinRunDeps {
  /** What its maker may reach now (scopes.ts reachNow); null when they are no longer in the family. */
  reach(): Promise<readonly Grant[] | null>;
  pins: Pick<MacPins, "claim">;
  /** The person's Macs (lib/devices.ts computersOf). */
  macs(person: string): Promise<Device[]>;
  /** One of the maker's Macs asked, by its `who` (lib/computer.ts). */
  ask(who: string, req: ComputerRequest): Promise<ComputerResult>;
}

export interface PinRun {
  ok: boolean;
  /** Code's words only, never what it printed: for Routines' last run. */
  detail: string;
  /** What to tell its person; null for nothing. */
  text: string | null;
}

const ELSEWHERE = "what it started elsewhere (over ssh, say) may still be running: check before running it again";

/** How it ended, from the Mac's answer (jarvis-desktop src/run.ts ranHow, src/computer.ts), and what it printed. */
function ended(r: ComputerResult): { ok: boolean; what: string; output: string } {
  if (r === "offline") return { ok: false, what: "it did not answer: it may be asleep or off, or have control switched off", output: "" };
  if (r === "late") return { ok: false, what: `it took too long to answer, and may still be running there; ${ELSEWHERE}`, output: "" };
  if (r === "old") return { ok: false, what: "its Jarvis app could not take it", output: "" };
  if (!r.ok && r.text.startsWith("This Mac is busy")) return { ok: false, what: "it was busy with something else Jarvis asked", output: "" };
  const nl = r.text.indexOf("\n");
  const head = nl < 0 ? r.text : r.text.slice(0, nl);
  const rest = nl < 0 ? "" : r.text.slice(nl + 1);
  const code = /^Exit code (-?\d+)\.$/.exec(head);
  if (code) return { ok: r.ok && code[1] === "0", what: `exit code ${code[1]}`, output: rest };
  // No exit code: a signal ended it, or it could not start (jarvis-desktop src/run.ts).
  if (head === "Exit code null.") return { ok: false, what: `it ended without an exit code: killed, or it could not start; ${ELSEWHERE}`, output: rest };
  if (head.startsWith("Stopped on the Mac")) return { ok: false, what: `stopped on the Mac; ${ELSEWHERE}`, output: rest };
  const out = /^Out of time after (\d+) s/.exec(head);
  if (out) return { ok: false, what: `out of time after ${out[1]} s; ${ELSEWHERE}`, output: rest };
  // Anything else is the Mac's to say: quoted whole, as what it printed is.
  return { ok: false, what: "the Mac did not run it", output: r.text };
}

/**
 * A routine's pinned command, run by code: checked, claimed, sent exactly as
 * pinned to the Mac it was pinned for, and read. Nothing the routine carries
 * (an event's words, a page's reading) goes into it: only the pin's text.
 */
export async function runPin(r: Routine, now: number, d: PinRunDeps): Promise<PinRun> {
  const refused = (why: string): PinRun => ({ ok: false, detail: `not run: ${why}`, text: `Not run: ${why}.` });
  if (r.action.kind !== "command") return refused("it is not a pinned command's routine");
  // A routine runs as its person, whoever made it: one a device made is never run.
  if (!isPersonWho(r.createdBy)) return refused("it was made by a device");
  const grants = await d.reach();
  if (!grants || !allows(grants, "computer")) return refused("its maker may no longer use their Mac");
  const person = personOfWho(r.createdBy);
  // Theirs only: a pin is looked for among its maker's own.
  const pin = await d.pins.claim(person, r.action.pin, now);
  if (typeof pin === "string") return refused(pin);
  if ("gap" in pin) return { ok: false, detail: pin.gap, text: null };
  const mac = (await d.macs(person)).find((m) => m.id === pin.mac);
  if (!mac) return refused(`${pin.macName} is no longer linked`);
  const e = ended(await d.ask(deviceWho(mac.id, mac.owner), { op: "run", act: null, element: null, text: pin.text, picture: false, ms: RUN_MS }));
  const detail = `${e.ok ? "ran" : "failed"} on ${mac.name}: ${e.what}`;
  if (e.ok && r.action.report === "failed") return { ok: true, detail, text: null };
  const output = e.output.trim();
  // Under a fixed label, never the pin's name: the fence is known by its label (lib/quote.ts hasQuoted, ownPart).
  const said = `${e.ok ? "Ran" : "Failed"} on ${mac.name}: ${e.what}.`;
  return { ok: e.ok, detail, text: output ? `${said}\n${asQuotedData("output", output.slice(-OUTPUT_MAX), OUTPUT_WRITER)}` : said };
}
