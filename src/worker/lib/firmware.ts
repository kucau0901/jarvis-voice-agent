import type { Storage } from "./state-host.ts";
import { sha256Hex } from "./devices.ts";
import { b64u, fromB64u } from "./webauthn.ts";

/**
 * The firmware of the household's wall panels (an ESP32-P4 screen of their
 * own, not a panel of the Home tab): an admin uploads a build in Settings, and
 * the panels fetch it (routes/firmware.ts; docs/DESIGN.md, "The wall panel's
 * firmware"). The newest few are kept, one of them the latest, so an admin can
 * go back to one that worked.
 *
 * What a file is, and which version, is read from the file itself: the header
 * every ESP-IDF app carries, and the SHA-256 at its end.
 */

export interface Firmware {
  /** The SHA-256 of the app's ELF file, which the build wrote in it: 64 hex digits. The panel knows its own. */
  id: string;
  version: string;
  size: number;
  /** When it was uploaded. */
  at: number;
  /** Whether it is the one panels are to have: one of those kept, or none. */
  latest: boolean;
}

/** The size of each of the panel's two app slots. */
export const MAX_FIRMWARE = 0x600000;
const KEPT = 3;
/** A piece as it is stored, and at most what one download gives: as text, under the 2 MB a stored value may be. */
const PIECE = 1024 * 1024;

const LIST = "firmware:list";
const partKey = (id: string, n: number) => `firmware:part:${id}:${n}`;

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
/** Text of a fixed length in the header: to its NUL, and only what can be printed. */
const textAt = (b: Uint8Array, from: number): string => {
  const field = [...b.subarray(from, from + 32)];
  const end = field.indexOf(0);
  return String.fromCharCode(...field.slice(0, end < 0 ? 32 : end).filter((c) => c >= 0x20 && c <= 0x7e));
};

/** Which build of the panel's firmware this file is, or why it is none, in words. */
export async function firmwareIn(bytes: Uint8Array): Promise<Pick<Firmware, "id" | "version"> | string> {
  const cut = "that file was cut short, or changed on its way here: copy it again from the computer that built it";
  if (!bytes.length) return "that file is empty";
  if (bytes[0] !== 0xe9) return "that is not firmware: choose jarvis_panel.bin, from the panel's build folder";
  // Shorter than its header and the hash at its end.
  if (bytes.length < 0xd0 + 32) return cut;
  const at = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (at.getUint32(0x20, true) !== 0xabcd5432) return "that firmware does not say what it is (a bootloader, say): choose jarvis_panel.bin, from the panel's build folder";
  const project = textAt(bytes, 0x50);
  if (project !== "jarvis_panel") return `that is firmware for "${project}", not for the wall panel`;
  if (at.getUint16(0x0c, true) !== 0x12) return "that firmware is for another chip: the wall panel's is an ESP32-P4";
  if (bytes[0x17] !== 1) return "that firmware has no hash at its end to check it by: build it again with one, as ESP-IDF does unless told not to";
  if ((await sha256Hex(bytes.slice(0, -32).buffer)) !== hex(bytes.subarray(-32))) return cut;
  return { id: hex(bytes.subarray(0xb0, 0xd0)), version: textAt(bytes, 0x30) };
}

export class FirmwareStore {
  private storage: Storage;
  constructor(storage: Storage) {
    this.storage = storage;
  }

  /** The kept ones, newest first. */
  async list(): Promise<Firmware[]> {
    return (await this.storage.get<Firmware[]>(LIST)) ?? [];
  }

  /** One uploaded, the latest at once; the oldest beyond KEPT goes. The same build again is only made the latest. Why not, in words. */
  async add(bytes: Uint8Array, now: number): Promise<Firmware | string> {
    const is = await firmwareIn(bytes);
    if (typeof is === "string") return is;
    const again = await this.use(is.id);
    if (again) return again;
    const f: Firmware = { ...is, size: bytes.length, at: now, latest: true };
    const all = [f, ...(await this.list()).map((x) => ({ ...x, latest: false }))];
    // All written together, nothing waited on between reading the list and writing it: it never names one whose pieces are not there.
    const write = [this.storage.put(LIST, all.slice(0, KEPT))];
    for (let n = 0; n * PIECE < f.size; n++) write.push(this.storage.put(partKey(f.id, n), b64u(bytes.subarray(n * PIECE, (n + 1) * PIECE))));
    await Promise.all(write);
    for (const x of all.slice(KEPT)) await this.drop(x);
    return f;
  }

  /** A kept one made the latest; null where it is not kept. */
  async use(id: string): Promise<Firmware | null> {
    const all = (await this.list()).map((x) => ({ ...x, latest: x.id === id }));
    const f = all.find((x) => x.latest);
    if (!f) return null;
    await this.storage.put(LIST, all);
    return f;
  }

  /** One removed. Removing the latest leaves none the latest, until one is chosen. */
  async remove(id: string): Promise<boolean> {
    const all = await this.list();
    const f = all.find((x) => x.id === id);
    if (!f) return false;
    await this.storage.put(LIST, all.filter((x) => x !== f));
    await this.drop(f);
    return true;
  }

  /** A kept one's bytes, from there to the end of the piece that is in; null where there are none. */
  async bytes(id: string, from: number): Promise<Uint8Array | null> {
    const f = (await this.list()).find((x) => x.id === id);
    if (!f || !Number.isInteger(from) || from < 0 || from >= f.size) return null;
    const part = await this.storage.get<string>(partKey(id, Math.floor(from / PIECE)));
    return part === undefined ? null : fromB64u(part).slice(from % PIECE);
  }

  private async drop(f: Firmware): Promise<void> {
    for (let n = 0; n * PIECE < f.size; n++) await this.storage.delete(partKey(f.id, n));
  }
}
