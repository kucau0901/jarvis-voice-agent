import type { Storage } from "./state-host.ts";
import { nameOf, Specialties, type Specialty } from "./specialties.ts";

/**
 * Specialties Jarvis learned by itself, put away when nobody uses them, as
 * Hermes's curator archives the skills it made: a way kept for a task that
 * never comes again only crowds what each question is matched against, and
 * what learning reads. Code decides, never a model: one learned by itself
 * (lib/learning.ts) and not used or changed for UNUSED_MS goes to its
 * person's Archived list (Memory → Specialties), where Put back returns it as
 * it was. One its person wrote, imported or changed by hand is never put
 * away. Its notes and files stay where they are (lib/specialty-more.ts),
 * under its id: only its record moves, so it is matched by no question, read
 * by no job, and named by nothing until it is back.
 *
 * Used means followed: a question it was given to (lib/router.ts record), one
 * read in chat (tools/specialties.ts specialty_read), or a job that used it.
 */

/** Unused this long, one Jarvis learned is put away (Hermes archives at 30 days). */
export const UNUSED_MS = 30 * 86_400_000;
/** At most this many put away: past it, the rest stay where they are, for their person to forget. */
export const ARCHIVE_MAX = 100;

const usedKey = (person: string) => `specialty-used:${person}`;
const archiveKey = (person: string) => `specialty-archive:${person}`;

/** One put away, and when. */
export interface Archived extends Specialty {
  archivedAt: number;
}

export class Curator {
  private storage: Storage;
  private records: Specialties;
  constructor(storage: Storage) {
    this.storage = storage;
    this.records = new Specialties(storage);
  }

  /** When each was last followed, by its id. */
  private async lastUsed(person: string): Promise<Record<string, number>> {
    return (await this.storage.get<Record<string, number>>(usedKey(person))) ?? {};
  }

  async used(person: string, id: string, now: number): Promise<void> {
    await this.storage.put(usedKey(person), { ...(await this.lastUsed(person)), [id]: now });
  }

  async archived(person: string): Promise<Archived[]> {
    return (await this.storage.get<Archived[]>(archiveKey(person))) ?? [];
  }

  /**
   * Those of `learned` (the ids of the ways Jarvis learned by itself) unused
   * and unchanged for UNUSED_MS, put away. Their names, for the person to be
   * told.
   */
  async curate(person: string, learned: ReadonlySet<string>, now: number): Promise<string[]> {
    const used = await this.lastUsed(person);
    const had = await this.archived(person);
    const away = (await this.records.of(person))
      .filter((s) => learned.has(s.id) && now - Math.max(s.updatedAt, used[s.id] ?? 0) >= UNUSED_MS)
      .slice(0, Math.max(0, ARCHIVE_MAX - had.length));
    if (!away.length) return [];
    // Into the archive first, then out of the records: cut short between, one is in both, never in neither.
    await this.storage.put(archiveKey(person), [...had, ...away.map((s) => ({ ...s, archivedAt: now }))]);
    for (const s of away) await this.records.forget(person, s.id);
    return away.map((s) => s.name);
  }

  /** One put away, back as it was, and marked used now so it is not put away again at once. */
  async putBack(person: string, id: string, now: number): Promise<Specialty | string> {
    const all = await this.archived(person);
    const a = all.find((x) => x.id === id);
    if (!a) return "that is not put away";
    const { archivedAt: _, ...s } = a;
    const back = await this.records.restore(person, s);
    if (typeof back === "string") return back;
    await this.storage.put(archiveKey(person), all.filter((x) => x.id !== id));
    await this.used(person, id, now);
    return back;
  }

  /** One put away, forgotten, by its id or its name: its id, or null when none is. Its notes and files are its caller's to forget. */
  async drop(person: string, which: string): Promise<string | null> {
    const all = await this.archived(person);
    const name = nameOf(which);
    const a = all.find((x) => x.id === which || (!!name && nameOf(x.name) === name));
    if (!a) return null;
    await this.storage.put(archiveKey(person), all.filter((x) => x !== a));
    return a.id;
  }

  async clear(person: string): Promise<void> {
    await this.storage.delete(usedKey(person));
    await this.storage.delete(archiveKey(person));
  }
}
