import { liveSessionIds, type Role } from "./hub.ts";
import type { Env } from "../types.ts";
import type { Turn } from "./history.ts";
import {
  applyChanges as applySettingChanges,
  withRenames,
  type Changes,
  type SavedSettings,
} from "./settings.ts";
import type { StoredImage } from "./images.ts";
import type { Specialty } from "./specialties.ts";
import type { Turn as LearnedTurn } from "./learning.ts";
import type { Before, Draft, Meta, More, MoreInput, Source, Way } from "./specialty-more.ts";
import type { Offer } from "./specialty-share.ts";
import type { DraftListed, DraftWay, SpecialtyDraft } from "./specialty-drafts.ts";
import type { Archived } from "./curator.ts";
import type { Learned } from "./learn.ts";
import type { Pair } from "./true-now.ts";
import type { Project } from "./projects.ts";
import type { Skill, SkillView } from "./skills.ts";
import type { ComponentView, Listed, Offered } from "./components.ts";
import type { ReportReply, Suggested } from "./component-reports.ts";
import type { StoredPage } from "./pages.ts";
import type { Episode } from "./episodes.ts";
import type { Proposal, ProposalInput } from "./proposals.ts";
import type { Staged } from "./later.ts";
import { addToDay, budgetStep, emptyDay, report, spentOf, type DayTotals, type UsageEntry, type UsageReport } from "./usage.ts";
import { fromOthers, keep, type SharedTurn } from "./shared.ts";
import { personOfWho } from "./context.ts";
import {
  applyChanges,
  applyRefChanges,
  readDoc,
  readRefDoc,
  type Changeset,
  type MemoryDoc,
  type RefChangeset,
  type RefDoc,
} from "./memory.ts";
import { generateVapid, type VapidKeys } from "./webpush.ts";
import { cosine, fromB64, type Near } from "./embeddings.ts";
import type { Alert, Delivery, LiveResult, PushTarget } from "./alerts.ts";
import type { LiveClient } from "./live.ts";
import type { ComputerRequest, ComputerResult, ProcessRequest } from "./computer.ts";
import type { MacCommand, MacCommandEnd } from "./mac-commands.ts";
import type { MacPin, PinInput, PinPatch } from "./mac-pins.ts";
import type { Routine, RoutineInput, RunEntry } from "./routines.ts";
import type { Job, MacReport } from "./jobs.ts";
import type { HandOffKey } from "./handoff.ts";
import type { MacWait } from "./mac-build.ts";
import type { Relay, RelayKind } from "./relays.ts";
import type { ChatMessage } from "./chat.ts";
import type { Panel, PanelItem, Reading } from "./panels.ts";
import type { LoginView, SavedLogin } from "./vault.ts";
import type { Spot } from "./spots.ts";
import type { Days, Said } from "./conversation.ts";
import type { PlanFailure, PlanStatus } from "./chatgpt-plan.ts";
import type { Grant } from "./scopes.ts";
import type { Change, Prefs } from "./house.ts";
import { handledKey, markHandled, readLedger, type HandledEntry } from "./handled.ts";

/** What marking said, with the entries as storage now holds them. */
export interface HandledMarked {
  ok: true;
  added: string[];
  already: string[];
  items: HandledEntry[];
  count: number;
}

/**
 * Everything behind the one Durable Object, as plain code.
 *
 * Why an object at all: on the Workers free plan, KV allows 1,000 writes a day,
 * and a memory save, a daily device counter and a few caches all spend from it.
 * One busy device could exhaust it, after which memory saves fail silently
 * until 08:00 Malaysia time. KV is also eventually consistent and has no
 * compare-and-swap, so two sessions could still interleave a read and a write.
 * A SQLite-backed Durable Object — the only kind the free plan offers — allows
 * 100,000 rows written a day, and runs one request at a time: a changeset is
 * applied to the current document with nothing able to slip in between.
 *
 * Kept free of `cloudflare:workers` so Node can test it with a Map standing in
 * for storage. src/worker/state.ts is the thin class that hosts it.
 */

/** The part of DurableObjectStorage this uses. */
export interface Storage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T = unknown>(options: { prefix: string }): Promise<Map<string, T>>;
}

const MEM = "mem";
const REF = "ref";
/**
 * Whose memory: each person has a book, and a family has one they share
 * (lib/context.ts). "" is the first person's, kept under the names memory
 * always had; any other book is stored beside it under its own name.
 */
const memKey = (book = "") => (book ? `${MEM}:${book}` : MEM);
const refKey = (book = "") => (book ? `${REF}:${book}` : REF);
/** Vectors per book too, so one book's search never prunes another's. "vec2:" never matches "vec:". */
export const vecPrefix = (book = "") => (book ? `vec2:${book}:` : VEC);
/** Present once memory has been copied out of KV. */
const MIGRATED = "migrated:v1";
/** Where memory lived before, kept in KV untouched as a backup. */
const KV_MEM = "mem:v1";
const KV_REF = "mem:ref:v1";

/**
 * The last few exchanges with a device that sends one message at a time.
 *
 * The Even glasses never send a transcript, only the latest thing said, so
 * "turn it off" arrives with nothing for "it" to refer to. Enough turns to
 * resolve that; short enough that a question an hour later starts fresh.
 */
export const THREAD_MAX_TURNS = 6;
export const THREAD_IDLE_MS = 5 * 60_000;
const threadKey = (key: string) => `thread:${key}`;
/** Everything saved in the settings panel (lib/settings.ts). */
const SETTINGS = "settings:v1";

/*
 * Alerts (lib/alerts.ts): the key pair push services know Jarvis by, the
 * devices that turned notifications on, the last few alerts and where each
 * went, and one-time tickets for opening a live socket.
 */
const VAPID = "vapid:v1";
const PUSH = "push:";
/**
 * A browser the owner took off the list in Settings → Alerts. Kept so that the
 * browser re-sending its notifications when Jarvis opens (resync) does not put
 * it straight back; turning notifications on again on that browser clears it.
 */
const PUSH_REMOVED = "pushoff:";
const PUSH_REMOVED_KEEP_MS = 90 * 86_400_000;
/** The conversation shared across the user's devices (lib/shared.ts). */
const SHARED = "convo:shared";
/** Usage (lib/usage.ts): a day's totals under its date, and the last questions. */
const USAGE_DAY = "usage:day:";
const USAGE_RECENT = "usage:recent";
/** The month's budget: which step of it (80, 100) the owner was last told of, for that month and that budget. */
const USAGE_TOLD = "usage:budget";
export const USAGE_RECENT_MAX = 50;
/** Thirteen months, so the same month last year can still be looked at. */
export const USAGE_KEEP_DAYS = 400;
const DELIVERIES = "alerts:log";
const TICKET = "ticket:";
/** Long enough to open a socket after asking for one; short enough that a ticket seen in a log is useless. */
export const TICKET_MS = 60_000;
export const DELIVERY_LOG_MAX = 30;
/**
 * Each is one push per alert. A person's beyond this: their own least
 * recently working is dropped, never another person's.
 */
export const MAX_PUSH_SUBS = 20;
/** In a row. A subscription refused this often is not coming back. */
const PUSH_GIVE_UP = 10;

export interface PushRecord extends PushTarget {
  /** "owner" or the device id that subscribed, so revoking the device ends its notifications. */
  who: string;
  /**
   * The sign-in it was turned on under (a session id, lib/hub.ts), for a
   * family member's browser: signing out, here or from another screen, or
   * six months unused, ends its notifications too.
   */
  session?: string;
  createdAt: number;
  okAt?: number;
  failures: number;
}

/**
 * Meaning vectors, one per fact (lib/embeddings.ts): kept here beside memory
 * and compared here, so a search never ships them anywhere. `h` says which
 * text and model made the vector, so an edited fact is embedded again.
 */
const VEC = "vec:";
interface StoredVec {
  h: string;
  v: string;
}

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const randomId = (n: number) => {
  let s = "";
  for (const b of crypto.getRandomValues(new Uint8Array(n))) s += ALPHABET[b & 31];
  return s;
};
export const TICKET_SHAPE = /^[0-9a-hjkmnp-tv-z]{32}$/;

async function endpointId(endpoint: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  return [...d.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface ThreadRecord {
  turns: Turn[];
  at: number;
}

export class StateHost {
  private storage: Storage;
  private env: Env;
  private migrating: Promise<void> | null = null;

  constructor(storage: Storage, env: Env) {
    this.storage = storage;
    this.env = env;
  }

  /**
   * Copy memory out of KV, once.
   *
   * If KV cannot be read this THROWS rather than starting empty: an object that
   * began from nothing would be authoritative from then on, and every saved
   * fact would be gone. Failing this request and retrying the next is far
   * cheaper. KV's copy is left where it is, as a backup.
   */
  ready(): Promise<void> {
    this.migrating ??= this.migrate().catch((e) => {
      this.migrating = null;
      throw e;
    });
    return this.migrating;
  }

  private async migrate(): Promise<void> {
    if (await this.storage.get(MIGRATED)) return;
    const [hot, cold] = await Promise.all([
      this.env.CONFIG.get(KV_MEM, "json"),
      this.env.CONFIG.get(KV_REF, "json"),
    ]);
    await this.storage.put(MEM, readDoc(hot));
    await this.storage.put(REF, readRefDoc(cold));
    await this.storage.put(MIGRATED, Date.now());
  }

  async loadMemory(book = ""): Promise<MemoryDoc> {
    await this.ready();
    return readDoc(await this.storage.get(memKey(book)));
  }

  async loadReference(book = ""): Promise<RefDoc> {
    await this.ready();
    return readRefDoc(await this.storage.get(refKey(book)));
  }

  /**
   * Apply a store's changes to memory as it is now, and return the result.
   *
   * Nothing between the read and the write here yields to another request —
   * storage calls do not open a Durable Object's input gate — so this is the
   * compare-and-swap KV never had.
   */
  async applyMemory(
    cs: Changeset | null,
    rcs: RefChangeset | null,
    book = "",
  ): Promise<{ doc?: MemoryDoc; ref?: RefDoc }> {
    await this.ready();
    const out: { doc?: MemoryDoc; ref?: RefDoc } = {};
    if (rcs) {
      out.ref = applyRefChanges(readRefDoc(await this.storage.get(refKey(book))), rcs);
      await this.storage.put(refKey(book), out.ref);
    }
    if (cs) {
      out.doc = applyChanges(readDoc(await this.storage.get(memKey(book))), cs);
      await this.storage.put(memKey(book), out.doc);
    }
    return out;
  }

  /**
   * Count one device request against its daily allowance, atomically.
   *
   * Replaces a KV read plus a KV write on EVERY device request — the single
   * biggest spender of the free plan's 1,000 writes. One record per device,
   * reset when the day changes, so nothing accumulates.
   */
  /** A Telegram update not seen before (routes/telegram.ts): true the first time, false for Telegram's retry of it. The last 100. */
  async telegramSeen(updateId: number): Promise<boolean> {
    const ids = (await this.storage.get<number[]>("tg:seen")) ?? [];
    if (ids.includes(updateId)) return false;
    await this.storage.put("tg:seen", [...ids, updateId].slice(-100));
    return true;
  }

  /** A person's handled ledger (lib/handled.ts), oldest first. */
  async handledList(person: string): Promise<HandledEntry[]> {
    return readLedger(await this.storage.get(handledKey(person)));
  }

  /**
   * Mark comments handled by hand, all or none, and say what the ledger then
   * holds for them, read back from storage rather than assumed.
   *
   * One read and one write with nothing between, as `consume` is, so two
   * requests cannot drop each other's marks. Marking one already there writes
   * nothing. Full, it refuses: an old mark is never dropped to make room.
   * A stored ledger that is not one throws on the read (readLedger), before
   * any write: it is never replaced by a partial reading of itself.
   */
  async handledMark(person: string, ids: string[], now = Date.now()): Promise<HandledMarked | { ok: false; error: string; full?: true }> {
    const key = handledKey(person);
    const m = markHandled(readLedger(await this.storage.get(key)), ids, now);
    if (!m.ok) return m;
    if (m.added.length) await this.storage.put(key, m.next);
    const kept = readLedger(await this.storage.get(key));
    const asked = new Set([...m.added, ...m.already]);
    const items = kept.filter((e) => asked.has(e.id));
    if (items.length !== asked.size) throw new Error("handled ledger: a mark was not there when read back");
    return { ok: true, added: m.added, already: m.already, items, count: kept.length };
  }

  /**
   * Take one mark back: true when it was there and is now gone, false when it
   * was not there, and nothing written. Still there when read back is neither:
   * it throws, as handledMark does, so a removal that did not take is never
   * reported as a comment that was not marked.
   */
  async handledForget(person: string, id: string): Promise<boolean> {
    const key = handledKey(person);
    const kept = readLedger(await this.storage.get(key));
    const next = kept.filter((e) => e.id !== id);
    if (next.length === kept.length) return false;
    await this.storage.put(key, next);
    if (readLedger(await this.storage.get(key)).some((e) => e.id === id)) throw new Error("handled ledger: a mark was still there when read back after removing it");
    return true;
  }

  async consume(deviceId: string, cap: number, day: string): Promise<{ ok: boolean; n: number }> {
    const key = `spend:${deviceId}`;
    const rec = await this.storage.get<{ day: string; n: number }>(key);
    const n = rec?.day === day ? rec.n : 0;
    if (n >= cap) return { ok: false, n };
    await this.storage.put(key, { day, n: n + 1 });
    return { ok: true, n: n + 1 };
  }

  /**
   * A device's recent exchanges, or nothing once it has been idle too long.
   *
   * Does not wait on `ready()`: the thread has nothing to do with memory, and a
   * KV hiccup during migration should not cost a follow-up its context.
   */
  async loadThread(key: string, now = Date.now()): Promise<Turn[]> {
    const rec = await this.storage.get<ThreadRecord>(threadKey(key));
    if (!rec || now - rec.at > THREAD_IDLE_MS) return [];
    return rec.turns;
  }

  /**
   * Add turns and keep the newest few, as one read and one write.
   *
   * Atomic for the same reason `consume` is: two answers landing together
   * cannot drop each other's turns. An idle thread is replaced rather than
   * extended, and the record is overwritten in place, so it never grows.
   */
  /**
   * The settings saved in the panel. Not behind `ready()`: settings have
   * nothing to do with memory, and every request reads them.
   */
  async getSettings(): Promise<SavedSettings> {
    // Read under today's names, whatever an older version saved them as.
    return withRenames((await this.storage.get<SavedSettings>(SETTINGS)) ?? {});
  }

  /** Apply validated changes atomically, and return the result. */
  async putSettings(changes: Changes, now = Date.now()): Promise<SavedSettings> {
    const next = applySettingChanges(await this.getSettings(), changes, now);
    await this.storage.put(SETTINGS, next);
    return next;
  }

  async appendThread(key: string, turns: Turn[], now = Date.now()): Promise<Turn[]> {
    const rec = await this.storage.get<ThreadRecord>(threadKey(key));
    const prior = rec && now - rec.at <= THREAD_IDLE_MS ? rec.turns : [];
    const next = [...prior, ...turns].slice(-THREAD_MAX_TURNS);
    await this.storage.put(threadKey(key), { turns: next, at: now });
    return next;
  }

  /* ---------- meaning (lib/embeddings.ts) ---------------------------------- */

  /** Which of these facts have no vector, or one made from different text. */
  async vectorsNeeded(items: { id: string; hash: string }[], book = ""): Promise<string[]> {
    const pre = vecPrefix(book);
    const have = await this.storage.list<StoredVec>({ prefix: pre });
    return items.filter((i) => have.get(pre + i.id)?.h !== i.hash).map((i) => i.id);
  }

  /**
   * Store any new vectors, then rank facts by closeness to the question.
   *
   * `ids` is every fact there is. When the caller read all of memory
   * successfully, `prune` removes the vectors of facts no longer in it; it is
   * off after a failed read, or a storage blip would wipe good vectors.
   */
  async searchVectors(
    query: string,
    put: { id: string; hash: string; v: string }[],
    ids: string[],
    k: number,
    prune: boolean,
    book = "",
  ): Promise<Near[]> {
    const pre = vecPrefix(book);
    for (const p of put) await this.storage.put(pre + p.id, { h: p.hash, v: p.v } satisfies StoredVec);
    const keep = new Set(ids);
    const q = fromB64(query);
    const out: Near[] = [];
    for (const [key, s] of await this.storage.list<StoredVec>({ prefix: pre })) {
      const id = key.slice(pre.length);
      if (!keep.has(id)) {
        if (prune) await this.storage.delete(key);
        continue;
      }
      out.push({ id, score: cosine(q, fromB64(s.v)) });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(50, k)));
  }

  /* ---------- alerts ------------------------------------------------------- */

  /** Made on first use and kept: a new pair would orphan every existing subscription. */
  async vapid(): Promise<VapidKeys> {
    const have = await this.storage.get<VapidKeys>(VAPID);
    if (have) return have;
    const made = await generateVapid();
    await this.storage.put(VAPID, made);
    return made;
  }

  async vapidPublicKey(): Promise<string> {
    return (await this.vapid()).publicKey;
  }

  async listPushSubs(now = Date.now()): Promise<PushRecord[]> {
    const all = [...(await this.storage.list<PushRecord>({ prefix: PUSH })).values()];
    if (!all.some((s) => s.session)) return all;
    // One whose sign-in has ended goes: whoever has that browser now is not that person.
    const live = await liveSessionIds(this.storage, now);
    const kept: PushRecord[] = [];
    for (const s of all) {
      if (s.session && !live.has(s.session)) await this.storage.delete(PUSH + s.id);
      else kept.push(s);
    }
    return kept;
  }

  /** Subscribing again from the same browser replaces its record rather than adding one. */
  /**
   * Add a browser's notifications, or refresh them. `resync` is the browser
   * re-sending them on its own when Jarvis opens; it is refused (null) for a
   * browser the owner removed, and keeps the record's history. Anything else
   * is someone turning notifications on, which also undoes a removal.
   */
  async addPushSub(
    input: Omit<PushRecord, "id" | "createdAt" | "failures" | "okAt">,
    now = Date.now(),
    opts: { resync?: boolean } = {},
  ): Promise<PushRecord | null> {
    const id = await endpointId(input.endpoint);
    if (opts.resync && (await this.storage.get(PUSH_REMOVED + id))) return null;
    if (!opts.resync) await this.storage.delete(PUSH_REMOVED + id);
    const all = await this.listPushSubs();
    const had = all.find((s) => s.id === id);
    // Counted per person, their devices included: one member filling theirs must not push out everyone else's.
    const mine = all.filter((s) => personOfWho(s.who) === personOfWho(input.who));
    if (!had && mine.length >= MAX_PUSH_SUBS) {
      const stalest = mine.sort((a, b) => (a.okAt ?? a.createdAt) - (b.okAt ?? b.createdAt))[0]!;
      await this.storage.delete(PUSH + stalest.id);
    }
    // The same browser again keeps when it was added and when it last worked.
    const rec: PushRecord = {
      ...input,
      id,
      createdAt: had?.createdAt ?? now,
      ...(had?.okAt ? { okAt: had.okAt } : {}),
      failures: opts.resync ? (had?.failures ?? 0) : 0,
    };
    await this.storage.put(PUSH + id, rec);
    return rec;
  }

  /** By id (the panel) or by endpoint (the browser that owns it, turning notifications off). */
  async removePushSub(idOrEndpoint: string, byOwner = false, now = Date.now()): Promise<boolean> {
    const id = idOrEndpoint.startsWith("https:") ? await endpointId(idOrEndpoint) : idOrEndpoint;
    if (byOwner) {
      await this.storage.put(PUSH_REMOVED + id, now);
      // A browser not seen again in three months has gone for good: its marker goes too.
      for (const [k, at] of await this.storage.list<number>({ prefix: PUSH_REMOVED })) {
        if (now - at > PUSH_REMOVED_KEEP_MS) await this.storage.delete(k);
      }
    }
    return this.storage.delete(PUSH + id);
  }

  /** A question and its answer, into the conversation shared across devices. */
  /**
   * One conversation per person, across their devices: never another
   * person's. "" (the first person) keeps the name it always had.
   */
  async appendShared(turns: SharedTurn[], now = Date.now(), book = ""): Promise<void> {
    const key = book ? `${SHARED}:${book}` : SHARED;
    const log = (await this.storage.get<SharedTurn[]>(key)) ?? [];
    await this.storage.put(key, keep([...log, ...turns], now));
  }

  /** What this person's other devices said recently, for a question from this one. */
  async recentShared(origin: string, now = Date.now(), book = ""): Promise<SharedTurn[]> {
    return fromOthers((await this.storage.get<SharedTurn[]>(book ? `${SHARED}:${book}` : SHARED)) ?? [], origin, now);
  }

  /** One question, job or live session, added to its day and to the recent list. */
  async recordUsage(e: UsageEntry, day: string): Promise<void> {
    const key = USAGE_DAY + day;
    const fresh = !(await this.storage.get<DayTotals>(key));
    await this.storage.put(key, addToDay((await this.storage.get<DayTotals>(key)) ?? emptyDay(day), e));
    const recent = (await this.storage.get<UsageEntry[]>(USAGE_RECENT)) ?? [];
    await this.storage.put(USAGE_RECENT, [...recent, e].slice(-USAGE_RECENT_MAX));
    // Once a day at most, the oldest days beyond the keep go.
    if (fresh) {
      const days = [...(await this.storage.list<DayTotals>({ prefix: USAGE_DAY })).keys()].sort();
      for (const k of days.slice(0, Math.max(0, days.length - USAGE_KEEP_DAYS))) await this.storage.delete(k);
    }
  }

  /**
   * Whether the month's spending has just passed a step of the budget (80% or
   * 100%), and what it comes to. Each step is said once a month; a budget
   * changed in the month starts again. Noted before it is said, so a retry
   * cannot say it twice.
   */
  async budgetCrossed(day: string, budget: number): Promise<{ step: 80 | 100; spent: number } | null> {
    const month = day.slice(0, 7);
    const days = [...(await this.storage.list<DayTotals>({ prefix: USAGE_DAY + month })).values()];
    const spent = spentOf(report(days, [], day).total);
    const was = await this.storage.get<{ month: string; budget: number; told: number }>(USAGE_TOLD);
    const told = was?.month === month && was.budget === budget ? was.told : 0;
    const step = budgetStep(spent, budget, told);
    if (!step) return null;
    await this.storage.put(USAGE_TOLD, { month, budget, told: step });
    return { step, spent };
  }

  /** This month so far, today, and the recent questions, as Settings → Usage shows them. */
  async usageReport(today: string, person?: string): Promise<UsageReport> {
    const days = [...(await this.storage.list<DayTotals>({ prefix: USAGE_DAY + today.slice(0, 7) })).values()];
    return report(days, (await this.storage.get<UsageEntry[]>(USAGE_RECENT)) ?? [], today, person);
  }

  async pushTargets(person: string): Promise<{ vapid: VapidKeys; subs: PushTarget[] }> {
    // One person's browsers: the first person's are the owner key's and the devices' (lib/context.ts).
    // Always one person's: when no person meant everyone's, a dropped argument sent
    // every alert to every phone in the family (state.ts, 2.0.0 to 2.1.0).
    const subs = (await this.listPushSubs()).filter((s) => personOfWho(s.who) === person);
    if (!subs.length) return { vapid: { publicKey: "", privateJwk: { kty: "EC" } }, subs: [] };
    return {
      vapid: await this.vapid(),
      subs: subs.map(({ id, endpoint, p256dh, auth, subject, label }) => ({ id, endpoint, p256dh, auth, subject, label })),
    };
  }

  async pushResults(results: { id: string; ok: boolean; gone: boolean }[], now = Date.now()): Promise<void> {
    for (const r of results) {
      const rec = await this.storage.get<PushRecord>(PUSH + r.id);
      if (!rec) continue;
      if (r.gone || (!r.ok && rec.failures + 1 >= PUSH_GIVE_UP)) {
        await this.storage.delete(PUSH + r.id);
        continue;
      }
      await this.storage.put(PUSH + r.id, r.ok ? { ...rec, okAt: now, failures: 0 } : { ...rec, failures: rec.failures + 1 });
    }
  }

  /** A revoked device stops getting notifications along with everything else. */
  async forgetPushFor(who: string): Promise<number> {
    let n = 0;
    for (const s of await this.listPushSubs()) {
      if (s.who === who && (await this.storage.delete(PUSH + s.id))) n++;
    }
    return n;
  }

  async logDelivery(d: Delivery): Promise<void> {
    const log = (await this.storage.get<Delivery[]>(DELIVERIES)) ?? [];
    await this.storage.put(DELIVERIES, [d, ...log].slice(0, DELIVERY_LOG_MAX));
  }

  async deliveries(): Promise<Delivery[]> {
    return (await this.storage.get<Delivery[]>(DELIVERIES)) ?? [];
  }

  /** For a notification that was tapped: it carries only the id. */
  async findAlert(id: string): Promise<Alert | null> {
    return (await this.deliveries()).find((d) => d.alert.id === id)?.alert ?? null;
  }

  /**
   * A browser cannot put a header on a WebSocket, so it asks for a ticket over
   * an authenticated request and opens the socket with that. Single use, and
   * short-lived, because it travels in a URL.
   */
  async mintTicket(client: Pick<LiveClient, "who" | "label" | "session">, now = Date.now()): Promise<string> {
    for (const [k, t] of await this.storage.list<{ exp: number }>({ prefix: TICKET })) {
      if (t.exp < now) await this.storage.delete(k);
    }
    const id = randomId(32);
    await this.storage.put(TICKET + id, { who: client.who, label: client.label, ...(client.session ? { session: client.session } : {}), exp: now + TICKET_MS });
    return id;
  }

  async takeTicket(id: string, now = Date.now()): Promise<Pick<LiveClient, "who" | "label" | "session"> | null> {
    if (!TICKET_SHAPE.test(id)) return null;
    const t = await this.storage.get<{ who: string; label: string; session?: string; exp: number }>(TICKET + id);
    if (!t) return null;
    await this.storage.delete(TICKET + id);
    return t.exp >= now ? { who: t.who, label: t.label, ...(t.session ? { session: t.session } : {}) } : null;
  }
}

/** Routines, which the object runs from its alarm (lib/scheduler.ts, state.ts). */
interface RoutineApi {
  listRoutines(): Promise<Routine[]>;
  addRoutine(input: RoutineInput, by: { who: string; grants: readonly Grant[] }): Promise<Routine | string>;
  updateRoutine(id: string, patch: { enabled?: boolean; name?: string }): Promise<Routine | string>;
  removeRoutine(id: string): Promise<boolean>;
  routinesOfDevice(who: string, scopes: Grant[] | null): Promise<number>;
  runRoutine(id: string): Promise<Routine | string>;
  routineRuns(id: string): Promise<RunEntry[]>;
  fireEvent(event: string, data?: string, only?: string): Promise<string[]>;
  /** A person's pinned Mac commands (lib/mac-pins.ts): listed, kept, changed (never their text or Mac), removed. */
  macPinsOf(person: string): Promise<MacPin[]>;
  macPinAdd(person: string, input: PinInput, by: string, now: number): Promise<MacPin | string>;
  macPinChange(person: string, id: string, patch: PinPatch): Promise<MacPin | string>;
  macPinRemove(person: string, id: string): Promise<boolean>;
  /** A command put to its person as a card to pin, kept only by their tap (mac_pin_keep): the proposal, or why not. */
  macPinPropose(input: ProposalInput, now: number): Promise<Proposal | string>;
}

/** Background jobs, which the object runs from the same alarm (lib/jobs.ts). */
interface JobApi {
  listJobs(): Promise<Job[]>;
  getJob(id: string): Promise<Job | undefined>;
  createJob(input: { title?: unknown; task?: unknown; engine?: unknown; reach?: unknown; mode?: unknown; repo?: unknown; team?: unknown; from?: unknown; table?: unknown; helpers?: unknown; specialty?: unknown; project?: unknown; coder?: unknown }, by: { who: string; grants: readonly Grant[]; held?: true }, staged?: string): Promise<Job | string>;
  /** Jarvis's own job for one asking (lib/jobs.ts Jobs.handOff): the one it made, or the one that asking made before. */
  handOffJob(input: { title?: unknown; task?: unknown }, by: { who: string; grants: readonly Grant[] }, key: HandOffKey): Promise<{ job: Job; existing: boolean } | string>;
  projectsOf(person: string): Promise<Project[]>;
  projectSave(person: string, input: { id?: unknown; name?: unknown; rules?: unknown }, now: number): Promise<Project | string>;
  projectForget(person: string, id: string): Promise<boolean>;
  projectPut(person: string, id: string, name: unknown, bytes: Uint8Array, now: number, beside?: boolean): Promise<Project | string>;
  projectDrop(person: string, id: string, n: number, now: number): Promise<Project | string>;
  projectFile(person: string, id: string, n: number): Promise<{ name: string; bytes: Uint8Array } | null>;
  projectNamed(person: string, texts: readonly string[]): Promise<Project | null>;
  jobTable(id: string): Promise<{ columns: string[]; rows: string[][] } | null>;
  cancelJob(id: string): Promise<Job | string>;
  stopJobHelper(id: string, t: number): Promise<Job | string>;
  jobUseKey(id: string): Promise<Job | string>;
  tellJob(id: string, input: { text?: unknown; question?: unknown; skip?: unknown }): Promise<Job | string>;
  jobsAsking(person: string): Promise<Job[]>;
  changeJobCard(id: string, input: { outcome?: unknown; limits?: unknown; assumptions?: unknown }): Promise<Job | string>;
  removeJob(id: string): Promise<boolean>;
}

/** The family's messages, passed on and chatted (lib/relays.ts, lib/chat.ts; state.ts). */
interface FamilyApi {
  relayCreate(input: {
    kind: RelayKind;
    from: string;
    fromName: string;
    to: string;
    text: string;
    after?: number;
    whenHome?: boolean;
    answerMin?: number;
  }): Promise<{ relays: Relay[]; noHome: string[] } | string>;
  relayAnswer(id: string, by: string, a: { status: "done" | "declined" | "answered"; answer?: string }): Promise<Relay | string>;
  relayCancel(id: string, by: string): Promise<Relay | string>;
  relaysFor(person: string): Promise<{ sent: Relay[]; received: Relay[] }>;
  relaysAwaiting(person: string): Promise<Relay[]>;
  chatPost(convo: string, msg: Omit<ChatMessage, "id" | "at">): Promise<ChatMessage>;
  chatMessages(convo: string, since?: number): Promise<ChatMessage[]>;
  chatConvos(person: string, family: { id: string; name: string }[]): Promise<{ id: string; title: string; last: ChatMessage | null; unread: number }[]>;
  chatSeen(person: string, convo: string, at: number): Promise<void>;
  familyPeople(): Promise<{ person: string; name: string; role: Role; chat: boolean; presence?: string }[]>;
  choresPoints(): Promise<{ person: string; name: string; points: number }[]>;
  resetPoints(): Promise<void>;
}

/** Moving a whole Jarvis to another place (lib/move.ts; state.ts). */
interface MoveApi {
  moveOut(after?: string): Promise<{ entries: [string, unknown][]; next: string | null }>;
  moveIn(entries: [string, unknown][]): Promise<void>;
  moveRead(keys: string[]): Promise<Map<string, unknown>>;
  moveHolds(): Promise<boolean>;
  moveClear(): Promise<void>;
  moveSettle(): Promise<void>;
}

/** Sign-ins a person saved for the browser, the passwords sealed (lib/vault.ts; state.ts). */
interface VaultApi {
  vaultAll(person: string): Promise<SavedLogin[]>;
  vaultList(person: string): Promise<LoginView[]>;
  vaultSave(person: string, login: Pick<SavedLogin, "origin" | "user" | "sealed">): Promise<LoginView | string>;
  vaultRemove(person: string, id: string): Promise<boolean>;
  /** The sites their routines may use the browser on by themselves. */
  vaultAloneSites(person: string): Promise<string[]>;
  vaultAloneAdd(person: string, site: string): Promise<string[] | string>;
  vaultAloneRemove(person: string, site: string): Promise<boolean>;
}

/** A person's places, each with a position (lib/spots.ts; state.ts). */
interface SpotsApi {
  spotsList(person: string): Promise<Spot[]>;
  spotSave(person: string, input: { name?: unknown; lat?: unknown; lng?: unknown; radius?: unknown }): Promise<Spot | string>;
  spotRemove(person: string, slug: string): Promise<boolean>;
}

/** What each person put on their Home tab (lib/panels.ts; state.ts). */
interface PanelApi {
  panelsOf(person: string): Promise<Panel[]>;
  panelSet(person: string, title: string, items: PanelItem[], mode: "add" | "replace"): Promise<Panel | string>;
  panelRemove(person: string, title: string, item: string | null): Promise<Panel[] | string>;
  panelOrder(person: string, ids: string[]): Promise<Panel[]>;
  panelOrderThings(person: string, panelId: string, keys: string[]): Promise<Panel | string>;
  panelAddNote(person: string, panelId: string, text: string): Promise<Panel | string>;
  panelTick(person: string, panelId: string, key: string): Promise<Panel | string>;
  panelClearTicked(person: string, panelId: string): Promise<Panel | string>;
  panelReading(person: string, tile: string): Promise<Reading | null>;
  panelClaimReading(person: string, tile: string, every: number, now: number): Promise<{ reading: Reading | null; go: boolean }>;
  panelKeepReading(person: string, tile: string, reading: Reading | null): Promise<void>;
}

/** Each person's conversation with Jarvis, kept (lib/conversation.ts; state.ts). */
interface ConversationApi {
  conversationOf(person: string, now: number): Promise<Said[]>;
  conversationAdd(person: string, said: Said[], now: number): Promise<void>;
  /** Chat started again empty, and every open screen of theirs told; with `forget`, all of it deleted. */
  conversationClear(person: string, forget?: boolean): Promise<void>;
  conversationLookBack(person: string, words: string, days: Days, around: string | null, timeZone: string, now: number): Promise<Said[]>;
  conversationSearch(person: string, words: string, limit: number, now: number): Promise<{ s: Said; holds: number }[]>;
  conversationPage(person: string, after: number, limit: number, now: number): Promise<{ n: number; s: Said }[]>;
  conversationSize(): Promise<{ messages: number; bytes: number }>;
}

/** Pictures Jarvis made (lib/images.ts; state.ts). */
interface ImageApi {
  imagePut(person: string, img: Pick<StoredImage, "mime" | "data" | "prompt">, now: number): Promise<string>;
  imageGet(person: string, id: string, now: number): Promise<StoredImage | null>;
}

/** Pages Jarvis made (lib/pages.ts): each person's own, opened by a link that carries its proof. */
interface PageApi {
  pagePut(person: string, page: Pick<StoredPage, "title" | "subtitle" | "sections">, now: number): Promise<string>;
  pageMine(person: string, id: string, now: number): Promise<StoredPage | null>;
  pageView(person: string, id: string, now: number): Promise<string | null>;
  pageShare(person: string, id: string, now: number): Promise<string | null>;
  pageUnshare(person: string, id: string, now: number): Promise<boolean>;
  pageOpen(id: string, token: string, now: number): Promise<StoredPage | null>;
}

/** Each person's specialties (lib/specialties.ts), what is recalled with a question (lib/router.ts), and which of what is saved may no longer be true (lib/true-now.ts). */
interface RecallApi {
  memoryPairs(put: readonly { id: string; hash: string; v: string }[], ids: readonly string[], book: string): Promise<Pair[]>;
  trueKept(book: string): Promise<string[]>;
  trueKeep(book: string, what: string): Promise<void>;
  specialtyForget(person: string, which: string): Promise<boolean>;
  specialtiesAll(person: string): Promise<Way[]>;
  specialtyWhole(person: string, id: string): Promise<{ specialty: Specialty; more: More } | null>;
  specialtyKeep(person: string, input: MoreInput, source: Source, mayFiles: boolean, now: number, meta?: Meta): Promise<Specialty | string>;
  specialtyShare(person: string, name: string, id: string, to: readonly string[], now: number): Promise<Specialty | string>;
  specialtyOffers(person: string, now: number): Promise<Offer[]>;
  specialtyOffer(person: string, offerId: string, now: number): Promise<{ offer: Offer; draft: Draft } | string>;
  specialtyOfferKeep(person: string, offerId: string, mayFiles: boolean, now: number): Promise<{ specialty: Specialty; left: number } | string>;
  specialtyOfferDecline(person: string, offerId: string): Promise<boolean>;
  specialtyPutBack(person: string, id: string, at: number, now: number): Promise<Specialty | string>;
  specialtyFirst(person: string, id: string): Promise<Before | null>;
  specialtyDrafts(person: string, now: number): Promise<DraftListed[]>;
  specialtyDraftRead(person: string, id: string, now: number): Promise<{ draft: SpecialtyDraft; way: DraftWay | null; stale: boolean } | string>;
  specialtyDraftKeep(person: string, id: string, baseHash: string, draftHash: string, mayComputer: boolean, now: number): Promise<Specialty | string>;
  specialtyDraftDrop(person: string, id: string): Promise<boolean>;
  specialtiesArchived(person: string): Promise<Archived[]>;
  specialtyUnarchive(person: string, id: string, now: number): Promise<Specialty | string>;
  specialtyRead(person: string, name: string, file: string, alone: boolean, now: number): Promise<string | null>;
  specialtyFile(person: string, id: string, n: number): Promise<{ name: string; bytes: Uint8Array } | null>;
  specialtyExport(person: string, id: string): Promise<{ name: string; bytes: Uint8Array } | null>;
  specialtyNamed(person: string, texts: readonly string[]): Promise<Specialty | null>;
  specialtyDraft(person: string, id: string, now: number): Promise<{ draft: Learned | null; scripts: string[]; title: string } | null>;
  episodesOf(person: string, now: number): Promise<Episode[]>;
  episodeAdd(person: string, e: Omit<Episode, "at" | "keys" | "seen">, now: number): Promise<void>;
  episodeForget(person: string, id: string): Promise<boolean>;
  recallFor(person: string, ask: string, whole: boolean, alone: boolean): Promise<{ specialty: Specialty | null; past: Episode[]; more?: true; whole?: string; learned?: true; index?: { name: string; when: string[]; learned: boolean }[] }>;
  /** A turn that used tools, for learning to read (lib/learning.ts); it starts a look back when enough rounds have gone by. */
  learnNote(person: string, turn: LearnedTurn, rounds: number, remembered: boolean, now: number): Promise<void>;
  /** Look back now ("learn this"): "learning", or why not. */
  learnNow(person: string, hint: { text: string; theirs: boolean } | null, turn: LearnedTurn | null, now: number): Promise<string>;
}

/** The family's skills (lib/skills.ts): added in chat, keys set in Settings → Skills. */
interface SkillApi {
  skillsList(): Promise<SkillView[]>;
  skillsReady(): Promise<Skill[]>;
  skillAdd(input: { name: unknown; url: unknown; when: unknown; later: unknown; keyHeader: unknown; fields: unknown }, now: number): Promise<SkillView | string>;
  skillKey(id: string, key: unknown, now: number, origin?: string): Promise<SkillView | string>;
  skillRemove(which: string): Promise<SkillView | null>;
  skillAsked(input: { skill: string; person: string; about: string; digest: string; unasked?: boolean }, now: number): Promise<{ id: string } | string>;
  skillNewAddress(id: string, person: string, reach: unknown, now: number): Promise<{ skill: SkillView; token: string } | string>;
  skillDropAddress(id: string, now: number): Promise<SkillView | string>;
  skillReach(id: string, reach: unknown, now: number): Promise<SkillView | string>;
  skillByAddress(digest: string): Promise<{ id: string; name: string; person: string; reach: Grant[] } | null>;
  skillAnswer(digest: string, body: Record<string, unknown>, now: number): Promise<{ alert: Alert; at: number; holdUntil?: number } | { refused: 400 | 404 | 429; why: string }>;
}

/** Components (lib/components.ts): outside systems plugged in, set up in Settings → Components (routes/components.ts). */
interface ComponentApi {
  componentsList(day: string): Promise<(ComponentView & { today: { told: number; acted: number } })[]>;
  componentAdd(input: { name: unknown; url: unknown; label?: unknown }, by: string, taken: readonly string[], now: number): Promise<ComponentView | string>;
  componentKey(id: string, key: unknown, now: number): Promise<ComponentView | string>;
  componentTarget(id: string): Promise<{ label: string; name: string; url: string; key?: string } | null>;
  componentListed(id: string, listed: Listed, now: number): Promise<{ component: ComponentView; skipped: { name: string; why: string }[] } | string>;
  /** `owner`: whether the owner asks (routes/components.ts isOwner), who alone classes as reading a tool Jarvis took to act. */
  componentApprove(id: string, hash: unknown, classes: unknown, owner: boolean, now: number): Promise<ComponentView | string>;
  componentClasses(id: string, classes: unknown, owner: boolean, now: number): Promise<ComponentView | string>;
  componentAlone(id: string, alone: unknown, now: number): Promise<ComponentView | string>;
  componentShares(id: string, shares: unknown, people: readonly string[], now: number): Promise<ComponentView | string>;
  componentEnabled(id: string, enabled: unknown, now: number): Promise<ComponentView | string>;
  componentRename(id: string, name: unknown, now: number): Promise<ComponentView | string>;
  componentNewAddress(id: string, now: number): Promise<{ component: ComponentView; token: string } | string>;
  componentDropAddress(id: string, now: number): Promise<ComponentView | string>;
  componentRemove(id: string): Promise<boolean>;
  /** What one person is offered (tools/components.ts), keys included: never past the Worker. */
  componentsFor(person: string): Promise<Offered[]>;
  /** An acting tool about to run with nobody there: null to go ahead, counted; else why not. */
  componentActs(id: string, tool: string, args: Record<string, unknown>, now: number): Promise<string | null>;
  /** What it then did, told to `people` in words written from the call. */
  componentDid(id: string, tool: string, args: Record<string, unknown>, ok: boolean, people: readonly string[], now: number): Promise<void>;
  /** Whose reporting address a token's digest is. */
  componentInbox(digest: string): Promise<{ id: string } | null>;
  /** A report taken (lib/component-reports.ts): what to answer, and what to do by itself after answering. */
  componentReport(digest: string, body: Record<string, unknown>, now: number): Promise<{ reply: ReportReply; alone: Suggested[] } | "gone" | "bad">;
}

/** What jobs propose for a person's tap (lib/proposals.ts; routes/proposals.ts). */
interface ProposalApi {
  proposalsOf(person: string, now: number): Promise<Proposal[]>;
  proposalGet(person: string, id: string, now: number): Promise<Proposal | null>;
  proposalAdd(input: ProposalInput, now: number): Promise<Proposal | string>;
  proposalApprove(person: string, id: string, scopesNow: readonly Grant[] | null | undefined, approver: readonly Grant[], now: number): Promise<Proposal | string>;
  proposalDecline(person: string, id: string, now: number): Promise<Proposal | string>;
  lookAnswer(person: string, id: string, answer: "later" | "less", now: number): Promise<string | null>;
  houseWatchSet(entity: string, choice: "watch" | "ignore" | "default"): Promise<Prefs | string>;
  houseWatched(): Promise<Prefs>;
  houseWatchList(now: number): Promise<{ version: string; entities: string[]; urgent: string[] } | string>;
  houseEvents(batch: Change[], now: number): Promise<{ version: string; changed: number }>;
  noteAsk(person: string, who: string, ask: string, tools: string[], grants: readonly Grant[], now: number, house?: boolean): Promise<void>;
  proposalHeard(person: string, id: string, asked: string, now: number): Promise<void>;
  proposalWasHeard(person: string, id: string, asked: string, now: number): Promise<boolean>;
  proposalsLater(person: string): Promise<Staged[]>;
  proposalUndo(person: string, id: string, scopesNow: readonly Grant[] | null | undefined, approver: readonly Grant[], now: number): Promise<Proposal | string>;
  proposalFinish(person: string, id: string, outcome: { ok: boolean; text: string }, now: number): Promise<Proposal | null>;
  proposalAllowed(person: string): Promise<string[]>;
  proposalAllow(person: string, id: string, now: number): Promise<string | null>;
  proposalDisallow(person: string, category: string): Promise<boolean>;
}

/** The owner's ChatGPT plan, which model calls use first (lib/chatgpt-plan.ts; state.ts). */
interface PlanApi {
  chatgptStatus(now: number): Promise<PlanStatus>;
  chatgptStart(now: number): Promise<string>;
  chatgptFinish(pasted: string, now: number): Promise<PlanStatus | string>;
  chatgptToken(now: number): Promise<{ token: string; model: string | null } | null>;
  chatgptFailed(why: PlanFailure, now: number): Promise<{ first: boolean }>;
  chatgptSetModel(model: string | null): Promise<boolean>;
  chatgptDisconnect(): Promise<void>;
}

/** What the object adds itself, because it holds the sockets (state.ts). */
interface LiveApi {
  broadcast(alert: Alert, waitMs: number): Promise<LiveResult>;
  /** An alert into its person's conversation (lib/alerts.ts AlertState). */
  keepAlert(alert: Alert): Promise<boolean>;
  /** Whether an alert's person wants it talked about (lib/alerts.ts AlertState). */
  talkAbout(alert: Alert): Promise<boolean>;
  liveClients(): Promise<LiveClient[]>;
  /** Jarvis opened on the person's display glasses, by the glasses app on their phone: how many of their screens were told. */
  glassesOpen(person: string): Promise<number>;
  /** Which of these Macs (lib/computer.ts), by `who`, have a socket open now. */
  computersOnline(whos: string[]): Promise<string[]>;
  /** Ask one of `person`'s Macs to look, act or run a command, or about a background one, and wait for its answer. */
  computerAsk(person: string, who: string, req: ComputerRequest | ProcessRequest): Promise<ComputerResult>;
  /** Start a command in the background on one of `person`'s Macs (lib/mac-commands.ts): its handle, or what to say ("old": its app cannot yet). */
  macCommandStart(person: string, who: string, name: string, text: string): Promise<{ handle: string } | string>;
  /** `person`'s background commands, newest first. */
  macCommands(person: string): Promise<MacCommand[]>;
  /** A Mac's report that one of its background commands ended: true when taken (once), with its person told. */
  macCommandEnded(who: string, id: string, report: MacCommandEnd): Promise<boolean>;
  /** A Claude Code session on a person's Mac for a job of theirs (lib/mac-build.ts): begun by their tap; a round answered, or its files asked for, by the job; and what the Mac says of it. */
  macBuildStart(person: string, job: string, mac: string, sum: string): Promise<true | string>;
  macBuildSend(job: string, call: string, what: { reply: string } | { finish: true }): Promise<MacWait | string>;
  macBuildPending(who: string, build: string): Promise<{ job: string; phase: MacWait["phase"]; round: number; repo: string | null; base: string | null } | null>;
  macBuildHeard(who: string, build: string, report: MacReport): Promise<boolean>;
  /** Close a device's open screens and drop its notifications, when it is revoked or narrowed. */
  forgetDevice(who: string): Promise<void>;
  /**
   * Close the open screens of one sign-in, when it ends (its notifications end by themselves: listPushSubs)
   * or is locked on a shared screen. Told why: the app signs out only on "signed out" (app/alerts.ts).
   */
  closeSession(session: string, why?: "signed out" | "locked"): Promise<void>;
  /** Someone left the family: their routines stop, and nothing more is passed on to or from them. */
  forgetMember(person: string): Promise<void>;
}

/**
 * The owner's Facebook replies (lib/facebook-replies-runtime.ts; state.ts), for routes/facebook-replies.ts only.
 * Each answers null for anyone but the owner.
 */
interface FacebookRepliesApi {
  facebookRepliesStatus(person: string): Promise<Record<string, unknown> | null>;
  facebookRepliesPreflight(person: string): Promise<Record<string, unknown> | null>;
  facebookRepliesProfileCard(person: string, input: { pageId: unknown; postId: unknown }): Promise<Record<string, unknown> | null>;
  facebookRepliesEnable(person: string, input: { pageId: unknown; postIds: unknown }): Promise<Record<string, unknown> | null>;
  facebookRepliesDisable(person: string): Promise<Record<string, unknown> | null>;
  /** The one-shot, no-send observation (lib/facebook-observe.ts). */
  facebookObserveArm(person: string, input: { postId: unknown }): Promise<Record<string, unknown> | null>;
  facebookObserveCancel(person: string): Promise<Record<string, unknown> | null>;
}

/** What a Worker can call on the object. */
export type StateApi = Pick<
  StateHost,
  | "loadMemory"
  | "loadReference"
  | "applyMemory"
  | "consume"
  | "telegramSeen"
  | "handledList"
  | "handledMark"
  | "handledForget"
  | "loadThread"
  | "appendThread"
  | "getSettings"
  | "putSettings"
  | "vectorsNeeded"
  | "searchVectors"
  | "vapidPublicKey"
  | "listPushSubs"
  | "addPushSub"
  | "removePushSub"
  | "pushTargets"
  | "pushResults"
  | "logDelivery"
  | "deliveries"
  | "findAlert"
  | "mintTicket"
  | "recordUsage"
  | "usageReport"
  | "appendShared"
  | "recentShared"
> &
  LiveApi &
  RoutineApi &
  JobApi &
  FamilyApi &
  PanelApi &
  ConversationApi &
  ImageApi &
  RecallApi &
  SkillApi &
  ComponentApi &
  PageApi &
  ProposalApi &
  PlanApi &
  MoveApi &
  VaultApi &
  SpotsApi &
  FacebookRepliesApi;
