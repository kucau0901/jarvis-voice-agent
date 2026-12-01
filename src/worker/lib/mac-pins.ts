import { PIN_ID } from "./routines.ts";
import type { Storage } from "./state-host.ts";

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

/** Why this text cannot be pinned; null when it can. Never cleaned: what is shown is what runs. */
export function pinProblem(text: string): string | null {
  if (!text.trim()) return "say the command";
  if (text.length > MAX_PIN_TEXT) return `a pinned command is at most ${MAX_PIN_TEXT.toLocaleString("en-US")} characters: put the long part in a script on the Mac`;
  if (!/^[\x20-\x7e]+$/.test(text)) return "a pinned command is one line of plain characters (printable ASCII): no new lines or tabs, and nothing hidden or direction-changing";
  return null;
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
