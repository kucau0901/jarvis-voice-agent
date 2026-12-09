/**
 * The production wiring of Facebook replies: the scheduler (FacebookReplies,
 * lib/facebook-replies.ts) over the read-only source (facebookSource,
 * lib/facebook-source.ts) and the exact sender (exactSender,
 * lib/facebook-exact-sender.ts), with the coordinator's one claim and last
 * gate (lib/facebook-autoreply.ts) unchanged between them. Two callers only:
 * the object (state.ts: its alarm, rearm() and the owner's five methods) and,
 * through those methods, the owner's route (routes/facebook-replies.ts).
 *
 * What it adds, and nothing more:
 *
 * - A durable wake. The scheduler's own next wake (its SQL row) joins the one
 *   alarm. Never configured (no config table at all) is no wake and no
 *   statement but one read of the schema; turned off, or any part missing
 *   (a source contract, the exact sender's contracts, the browser, the
 *   drafter), is no wake: the alarm never runs it. With today's contracts the
 *   exact sender is null, so there is never a wake.
 * - Fresh browser deps for every call. Each read (probe, list, recheck) and
 *   each send is given its own BrowserDeps, made when it starts, so a slow
 *   draft cannot spend a later call's time and the send has a budget of its
 *   own (the sender's fixed waits alone pass 20 seconds).
 * - The owner's status: saved scope, schedule, enabled state, baseline, runs,
 *   open claims, what is missing, and how to stop it. IDs, counts and fixed
 *   words only.
 * - A no-send preflight: one probe and one listing of the source, read-only,
 *   and nothing else. It builds no scheduler, takes no lease, writes no
 *   schedule, takes no baseline, claims nothing, never asks the drafter and
 *   never builds a sender, so nothing can be typed or pressed. With a saved
 *   config it also reports the profile-card corroboration
 *   (lib/facebook-profile-card.ts) of the configured posts: one more read-only
 *   reading, evidence only, counted in no readiness, enable or run. With
 *   today's contracts (none) it refuses before any browser deps are made.
 * - The owner's one-post profile-card diagnostic (profileCardDiagnostic):
 *   one read-only reading of the front tab for one page ID and one post key
 *   given in the request, as lookups only. It reads and writes no config,
 *   schedule, baseline or claim, builds no sender and asks no drafter. With
 *   today's contracts (none) it reads structure only and says so.
 * - Enable, refused unless every real contract is there and proves itself in
 *   the same request: no part missing, a model that can answer, the source's
 *   probe acting as exactly the page asked (read during the probe), and its
 *   listing read cleanly. Anything short of that writes nothing.
 * - Disable, always allowed.
 *
 * There is no fallback: no other browser input, no other sender, no other
 * drafter, no flag, setting or stored value standing in for a contract.
 */
import type { Sql } from "./transcript.ts";
import type { BrowserDeps } from "./browser.ts";
import { isCommentId, isPostKey } from "./handled.ts";
import { POSTS_MAX, claims, disable, enable, readConfig, type SendPort } from "./facebook-autoreply.ts";
import { EVERY_MS, FacebookReplies, type Ask, type FacebookAdapter, type RunRecord, type TickResult } from "./facebook-replies.ts";
import { facebookSource, SOURCE_CONTRACT_NAMES, SOURCE_CONTRACTS, SOURCE_REASONS, type SourceContracts } from "./facebook-source.ts";
import { exactSender, EXACT_CONTRACTS, type ExactContracts } from "./facebook-exact-sender.ts";
import { profileCardDiagnostic, profileCardProof, PROFILE_CARD_CONTRACTS, type ProfileCardContracts, type ProfileCardDiagnostic } from "./facebook-profile-card.ts";
import { OWNER } from "./context.ts";

/** How long one read of the front tab may take. */
export const READ_MS = 20_000;
/** How long one send may take, from its first reading to its receipt after the reload. */
export const SEND_MS = 90_000;

/** How the owner turns it off. Said in every status. */
export const STOP = Object.freeze({ method: "POST", path: "/api/facebook/replies", body: Object.freeze({ action: "disable" }) });

export interface RepliesRuntimeDeps {
  sql: Sql;
  clock: () => number;
  /** The owner's handled ledger IDs, read now. */
  handled: () => Promise<ReadonlySet<string>>;
  /** Fresh BrowserDeps for one read, made when called; null without a browser. Never called at construction. */
  readBrowser: (() => BrowserDeps) | null;
  /** Fresh BrowserDeps for one send, made when called; null without a browser. Never called at construction. */
  sendBrowser: (() => BrowserDeps) | null;
  /** The tool-less drafter (an instruction and an input, words back); null for none. Only the scheduler calls it. */
  ask: Ask | null;
  /** Whether a model can answer now. Asked only by enable, never by a wake, a tick, status or preflight. */
  askable?: () => Promise<boolean>;
  report?: (r: RunRecord) => Promise<void>;
}

export interface RepliesContracts {
  source: SourceContracts;
  exact: ExactContracts | null;
  /** The profile-card corroboration's (lib/facebook-profile-card.ts). Preflight evidence only: never part of readiness, enable or a run. */
  profileCard?: ProfileCardContracts | null;
}

/** The production contracts, exactly as their modules export them. */
const PRODUCTION: RepliesContracts = Object.freeze({ source: SOURCE_CONTRACTS, exact: EXACT_CONTRACTS, profileCard: PROFILE_CARD_CONTRACTS });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (s: unknown): s is string => typeof s === "string" && s.trim() !== "";
const SOURCE_WORDS: ReadonlySet<string> = new Set(SOURCE_REASONS);
const SIDES: ReadonlySet<string> = new Set(["request", "browser", "page", "evidence", "contract"]);
const CONTRACT_NAMES: ReadonlySet<string> = new Set(SOURCE_CONTRACT_NAMES);

/** The exact sender's contracts as exactSender reads them, and not empty. */
const exactReady = (c: ExactContracts | null): c is ExactContracts => !!c && c.submit === "control" && text(c.author) && text(c.replies);

/** A source answer as the owner may see it: ok and counts, or a fixed refusal word, its side, the contracts missing and counts. */
function sourceView(v: unknown): Record<string, unknown> {
  if (!isObj(v)) return { ok: false, refused: "unreadable", side: null, unverified: [], evidence: null };
  const evidence = isObj(v.evidence) ? Object.fromEntries(Object.entries(v.evidence).filter(([, n]) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) : null;
  if (v.ok === true) {
    const out: Record<string, unknown> = { ok: true };
    if (isCommentId(v.pageId)) out.pageId = v.pageId;
    if (typeof v.observedAt === "number") out.observedAt = v.observedAt;
    if (Array.isArray(v.items)) out.items = v.items.length;
    if (isObj(v.coverage)) out.coverage = { complete: v.coverage.complete === true, from: typeof v.coverage.from === "number" ? v.coverage.from : null };
    if (evidence) out.evidence = evidence;
    return out;
  }
  return {
    ok: false,
    refused: typeof v.refused === "string" && SOURCE_WORDS.has(v.refused) ? v.refused : "unreadable",
    side: typeof v.side === "string" && SIDES.has(v.side) ? v.side : null,
    unverified: Array.isArray(v.unverified) ? v.unverified.filter((n): n is string => typeof n === "string" && CONTRACT_NAMES.has(n)) : [],
    evidence,
  };
}

/** A run, in the fixed words the owner is told: no comment's or draft's words, ever. */
export function repliesSaid(r: RunRecord): string {
  const parts = [`Facebook replies: ${r.outcome}`];
  if (r.reason) parts.push(r.reason);
  if (r.commentId) parts.push(`comment ${r.commentId}`);
  if (r.replyId) parts.push(`reply ${r.replyId}`);
  if (r.count !== null) parts.push(`count ${r.count}`);
  return parts.join(" · ");
}

export type EnableResult = { ok: true; since: number; gen: number } | { ok: false; status: 400 | 409; error: string; missing: string[]; probe?: Record<string, unknown>; list?: Record<string, unknown> };

export interface RepliesRuntime {
  /** The scheduler's next wake, or null. Never configured: null, and nothing is created. */
  wake(): number | null;
  /** One tick if, and only if, its own wake is due; else null and nothing is touched. */
  tick(): Promise<TickResult | null>;
  /** What is missing for it to run, in a fixed order; empty when every part is there. */
  missing(): string[];
  status(): Record<string, unknown>;
  preflight(): Promise<Record<string, unknown>>;
  /** One read-only reading about one post; touches no stored state. Evidence only, granting nothing. */
  profileCard(input: { pageId: unknown; postId: unknown }): Promise<ProfileCardDiagnostic>;
  enable(input: { pageId: unknown; postIds: unknown }): Promise<EnableResult>;
  disable(): { ok: true; active: false };
}

/** The production runtime: the contracts as their modules export them, and no other. */
export function productionReplies(d: RepliesRuntimeDeps): RepliesRuntime {
  return repliesRuntime(d, PRODUCTION);
}

/** The runtime over given contracts. Production goes through productionReplies(); tests give stand-ins. */
export function repliesRuntime(d: RepliesRuntimeDeps, contracts: RepliesContracts): RepliesRuntime {
  const { sql, clock } = d;
  const source = contracts.source;
  const exact = exactReady(contracts.exact) ? contracts.exact : null;
  const read = d.readBrowser;
  const send = d.sendBrowser;

  // Built per call, never at construction: no browser is asked until a method of the adapter is.
  const adapter: FacebookAdapter | null = read
    ? {
        probe: () => facebookSource(read(), source, clock).probe(),
        list: () => facebookSource(read(), source, clock).list(),
        recheck: (postId, commentId) => facebookSource(read(), source, clock).recheck(postId, commentId),
      }
    : null;
  const sender: SendPort | null =
    exact && send
      ? {
          send: (target, words, ready) => {
            const s = exactSender(send(), exact);
            // Never: its contracts were read above. A throw stops the coordinator before its gate, unsent.
            if (!s) throw new Error("no exact sender");
            return s.send(target, words, ready);
          },
        }
      : null;

  /** Whether anything was ever configured: the config table exists. Reads the schema only. */
  const configured = (): boolean => sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fb_autoreply_config'").toArray().length > 0;

  const scheduler = (): FacebookReplies => new FacebookReplies({ sql, person: OWNER, clock, handled: d.handled, adapter, sender, ask: d.ask, report: d.report });

  const missing = (): string[] => {
    const out: string[] = [];
    for (const k of SOURCE_CONTRACT_NAMES) if (!text((source as unknown as Record<string, unknown>)[k])) out.push(`source.${k}`);
    if (!exact) out.push("exact.contracts");
    if (!read || !send) out.push("browser");
    if (!d.ask) out.push("drafter");
    return out;
  };

  const wake = (): number | null => (configured() ? scheduler().nextWake() : null);

  const configView = () => {
    if (!configured()) return null;
    const cfg = readConfig(sql, OWNER);
    return cfg ? { enabled: cfg.enabled, pageId: cfg.pageId, postIds: [...cfg.postIds], since: cfg.since, gen: cfg.gen } : null;
  };

  return {
    wake,

    async tick() {
      const at = wake();
      if (at === null || at > clock()) return null;
      return scheduler().tick();
    },

    missing,

    status() {
      const cfg = configView();
      const s = configured() ? scheduler().status() : null;
      const all = configured() ? claims(sql, OWNER) : [];
      const open = all.filter((c) => c.state === "claimed" || c.state === "sending" || c.state === "unresolved").map((c) => ({ commentId: c.commentId, postId: c.postId, state: c.state, at: c.at }));
      const counts: Record<string, number> = {};
      for (const c of all) counts[c.state] = (counts[c.state] ?? 0) + 1;
      const gaps = missing();
      return {
        ready: gaps.length === 0,
        missing: gaps,
        config: cfg,
        active: s?.active ?? false,
        parts: { adapter: !!adapter, sender: !!sender, drafter: !!d.ask },
        schedule: { nextWake: s?.nextWake ?? null, everyMs: EVERY_MS },
        baseline: s?.baseline ?? null,
        // The first run recorded since this enable's cutoff (runs are newest first), while it is kept.
        firstRun: (cfg && s ? s.runs.filter((r) => r.at >= cfg.since).at(-1) : null) ?? null,
        runs: s?.runs ?? [],
        open,
        claims: counts,
        stop: STOP,
      };
    },

    async preflight() {
      const gaps = missing();
      const cfg = configView();
      const base = { noSend: true, ready: gaps.length === 0, missing: gaps, config: cfg };
      if (!adapter) return { ...base, read: false, probe: null, list: null, profileCard: null };
      let probe: unknown;
      try {
        probe = await adapter.probe();
      } catch {
        probe = null;
      }
      let list: unknown;
      try {
        list = await adapter.list();
      } catch {
        list = null;
      }
      const p = sourceView(probe);
      // Evidence only, about the configured posts: read last, counted in nothing above or below, granting nothing.
      let profileCard: unknown = null;
      if (cfg && read) {
        try {
          profileCard = await profileCardProof(read, { pageId: cfg.pageId, postIds: cfg.postIds }, contracts.profileCard ?? null);
        } catch {
          profileCard = { evidenceOnly: true, outcome: "refused", reason: "unreadable", posts: [] };
        }
      }
      return { ...base, read: true, probe: p, list: sourceView(list), pageMatches: cfg && p.ok === true ? p.pageId === cfg.pageId : null, profileCard };
    },

    async profileCard(input) {
      const given = contracts.profileCard ?? null;
      try {
        return await profileCardDiagnostic(read, { pageId: input?.pageId, postId: input?.postId }, given);
      } catch {
        return { noSend: true, evidenceOnly: true, mode: given ? "owner" : "structure", outcome: "refused", reason: "unreadable", postId: null, view: null, counts: null, binding: null, owner: null };
      }
    },

    async enable(input) {
      const pageId = input.pageId;
      const postIds = input.postIds;
      if (!isCommentId(pageId)) return { ok: false, status: 400, error: "give the page's numeric ID", missing: [] };
      if (!Array.isArray(postIds) || postIds.length === 0 || postIds.length > POSTS_MAX || !postIds.every(isPostKey) || new Set(postIds).size !== postIds.length) {
        return { ok: false, status: 400, error: `list 1 to ${POSTS_MAX} posts, each a numeric ID or a pfbid:<owner>:<pfbid> key, once`, missing: [] };
      }
      const gaps = missing();
      if (gaps.length) return { ok: false, status: 409, error: "not turned on: not every part is verified", missing: gaps };
      if (!d.askable || !(await d.askable().catch(() => false))) return { ok: false, status: 409, error: "not turned on: no model can draft now", missing: ["model"] };
      // The contracts prove themselves here, read now, read-only: the page acted as, then a clean listing.
      const t0 = clock();
      let probed: unknown;
      try {
        probed = await adapter!.probe();
      } catch {
        probed = null;
      }
      const t1 = clock();
      const probe = sourceView(probed);
      const at = isObj(probed) ? probed.observedAt : null;
      if (probe.ok !== true || !isObj(probed) || probed.pageId !== pageId || typeof at !== "number" || at < t0 || at > t1) {
        return { ok: false, status: 409, error: "not turned on: the browser was not shown acting as that page just now", missing: [], probe };
      }
      let listed: unknown;
      try {
        listed = await adapter!.list();
      } catch {
        listed = null;
      }
      const list = sourceView(listed);
      if (list.ok !== true) return { ok: false, status: 409, error: "not turned on: the notifications listing could not be read", missing: [], probe, list };
      const r = enable(sql, OWNER, { pageId, postIds }, clock());
      if (!r.ok) return { ok: false, status: 409, error: r.error, missing: [] };
      return { ok: true, since: r.since, gen: readConfig(sql, OWNER)?.gen ?? 0 };
    },

    disable() {
      disable(sql, OWNER, clock());
      return { ok: true, active: false };
    },
  };
}
