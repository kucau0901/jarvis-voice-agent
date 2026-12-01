import type { Storage } from "./state-host.ts";
import type { Specialty } from "./specialties.ts";
import { type Draft, type SpecialtyMore } from "./specialty-more.ts";
import { sha256Hex } from "./devices.ts";
import { b64u } from "./webauthn.ts";

/**
 * A specialty shared with others in the family (Memory → Specialties,
 * routes/specialties.ts). Sharing keeps nothing of theirs: each is offered it,
 * reads it whole in their own list, and keeps it or not. What is kept is
 * copied by code from the sharer's, as it stood when it was shared; one
 * changed since is not, and is asked for again. Kept, it is theirs, marked
 * as shared by that person (Provenance "shared", trust "family"), and
 * changing it changes only theirs.
 *
 * One Jarvis learned by itself is not shared until its person has changed it
 * and made it theirs: nobody approved it, so nobody else is offered it.
 */

export interface Offer {
  id: string;
  /** Who shared it (a person, as memory names them), and what they are called. */
  from: string;
  fromName: string;
  /** Their specialty, and when it was last changed when it was shared. */
  way: string;
  name: string;
  changedAt: number;
  at: number;
}

const offersKey = (person: string) => `specialtyoffers:${person}`;
const MAX_OFFERS = 20;
/** An offer nobody answered goes after a month. */
const OFFER_MS = 30 * 86_400_000;
export const CHANGED = "they changed it since they shared it: ask them to share it again";
export const GONE = "that is no longer offered to you";

export class SpecialtyShares {
  private storage: Storage;
  private ways: SpecialtyMore;
  constructor(storage: Storage, ways: SpecialtyMore) {
    this.storage = storage;
    this.ways = ways;
  }

  /** Those offered to them, newest first, while they wait. */
  async offers(person: string, now: number): Promise<Offer[]> {
    return ((await this.storage.get<Offer[]>(offersKey(person))) ?? []).filter((o) => now - o.at < OFFER_MS).sort((a, b) => b.at - a.at);
  }

  /** One of theirs offered to each of `to`, as it stands now: its name, or why not. A second share of it replaces the first. */
  async offer(from: string, fromName: string, id: string, to: readonly string[], now: number): Promise<Specialty | string> {
    const w = await this.ways.whole(from, id);
    if (!w) return "no such specialty";
    if (w.more.source === "self") return "Jarvis learned that one by itself: change it once, so it is yours, before you share it";
    for (const person of to.filter((p) => p !== from)) {
      const offer: Offer = { id: `o${now.toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36)}`, from, fromName, way: id, name: w.specialty.name, changedAt: w.specialty.updatedAt, at: now };
      const kept = (await this.offers(person, now)).filter((o) => !(o.from === from && o.way === id));
      await this.storage.put(offersKey(person), [offer, ...kept].slice(0, MAX_OFFERS));
    }
    return w.specialty;
  }

  /** What one offered to them holds, from the sharer's as it stands, to read before it is kept; why not, in words. */
  async read(person: string, offerId: string, now: number): Promise<{ offer: Offer; draft: Draft } | string> {
    const offer = (await this.offers(person, now)).find((o) => o.id === offerId);
    if (!offer) return GONE;
    const w = await this.ways.whole(offer.from, offer.way);
    if (!w) return `${offer.fromName || "they"} no longer ${offer.fromName ? "keeps" : "keep"} it`;
    if (w.specialty.updatedAt !== offer.changedAt) return CHANGED;
    const files: Draft["files"] = [];
    for (const f of w.more.files) {
      const got = await this.ways.file(offer.from, offer.way, f.n);
      if (got) files.push({ name: got.name, data: b64u(got.bytes) });
    }
    const { front } = await this.ways.meta(offer.from, offer.way);
    const { name, when, steps, why } = w.specialty;
    return { offer, draft: { name, when, steps, ...(why ? { why } : {}), text: w.more.text ?? "", files, notes: [`${offer.fromName || "Someone in the family"} shared this with you. Read all of it before you keep it: background jobs follow it, and may run its files in the workshop.`], ...(front ? { front } : {}) } };
  }

  /**
   * One offered to them, kept as the sharer has it, unchanged since it was
   * shared; their files too, if they may have files (`mayFiles`, the
   * workshop's). The offer goes either way.
   */
  async keep(person: string, offerId: string, mayFiles: boolean, now: number): Promise<{ specialty: Specialty; left: number } | string> {
    const r = await this.read(person, offerId, now);
    if (typeof r === "string") return r;
    const { offer, draft } = r;
    const files = mayFiles ? draft.files : [];
    const sha256 = await sha256Hex(JSON.stringify([draft.name, draft.when, draft.steps, draft.why ?? "", draft.text, draft.files]));
    const s = await this.ways.save(person, { ...draft, files }, "imported", mayFiles, now, {
      ...(draft.front ? { front: draft.front } : {}),
      from: { kind: "shared", identifier: offer.fromName || offer.from, trust: "family", sha256, at: now },
    });
    if (typeof s === "string") return s;
    await this.decline(person, offerId);
    return { specialty: s, left: draft.files.length - files.length };
  }

  /** Not wanted: the offer goes. */
  async decline(person: string, offerId: string): Promise<boolean> {
    const all = (await this.storage.get<Offer[]>(offersKey(person))) ?? [];
    const rest = all.filter((o) => o.id !== offerId);
    if (rest.length === all.length) return false;
    await this.storage.put(offersKey(person), rest);
    return true;
  }

  /** All offered to them gone (a person forgotten). */
  async clear(person: string): Promise<void> {
    await this.storage.delete(offersKey(person));
  }
}
