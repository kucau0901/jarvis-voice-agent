/**
 * A coordinator for replying to new comments on the owner's own Facebook
 * posts, one at a time, at most once each, ever.
 *
 * What it is not, yet: wired to anything. No route, tool, routine, job or
 * alarm imports this file, and there is no production source, send or
 * readback adapter for it: the diagnostics in lib/facebook-targets.ts give
 * neither post ownership, nor comment time, nor any way to send or read a
 * reply back (see their "unverified" literals). Every port here is injected,
 * and only tests inject them.
 *
 * The rules it keeps:
 *
 * - Off unless the owner turned it on. No config row, or one that does not
 *   read cleanly, is off. Turning it on sets a cutoff of "now": a comment
 *   made at or before it is never replied to, so the first enable answers no
 *   backlog, and every re-enable moves the cutoff forward, never back.
 *   Every enable also takes a new generation, stored apart and never moved
 *   back; a run belongs to the generation it began under, and one that sees
 *   another before claiming or before sending stops unsent.
 * - Only exact targets: a top-level comment (its parent is the post), on a
 *   post the owner listed when enabling, written by the page the owner named
 *   and not by that page itself, made after the cutoff, seen recently, read
 *   with a time that makes sense. All IDs are numeric text, one spelling.
 * - The owner's handled ledger wins: a comment marked there by hand is never
 *   claimed, and a mark made after the claim stops the send.
 * - One claim per comment, forever. Claiming is one SQL statement
 *   (INSERT … ON CONFLICT DO NOTHING RETURNING), so two runs at once, or a
 *   run after a restart, cannot both claim it. A claimed comment is never
 *   sent again, whatever became of the claim.
 * - Any claim not settled (claimed, sending, unresolved) stops every later
 *   send until the owner settles it by hand. A crash between "sending" and
 *   the answer leaves "sending", and that is never resumed.
 * - The target is fixed at claim time, by ID. It is read again before
 *   sending and must match exactly (post, author, parent, time, words);
 *   anything changed and the claim is abandoned unsent.
 * - "verified" only from a readback under the exact parent showing exactly
 *   one reply by the page that was not there before sending, whose ID is the
 *   one the send reported, and whose words are exactly the draft's. Anything
 *   else after a send (no ID, a throw, a mismatch, a readback that failed or
 *   could not tell) is "unresolved", kept, and never sent again.
 * - Words are data. A comment's words go to the drafter and are hashed to
 *   notice a change; a draft's words go to the sender and are compared on
 *   readback. Neither is parsed, and neither chooses a target, a state, or
 *   whether to send. There is no option that skips a check.
 *
 * Pure but for `crypto.subtle` (in Workers and Node alike): no storage of its
 * own beyond the `Sql` it is given, no browser, no clock but the one passed.
 */
import type { Sql } from "./transcript.ts";
import { isCommentId } from "./handled.ts";
import { OWNER } from "./context.ts";

/** A reading of a comment older than this is too old to act on. */
export const FRESH_MS = 2 * 60_000;
/** A comment older than this is never replied to, whatever the cutoff. */
export const MAX_AGE_MS = 24 * 3_600_000;
/** The most posts the owner may list. */
export const POSTS_MAX = 50;
/** The most candidates one listing may hold: more, and the listing is refused whole. */
export const CANDIDATES_MAX = 200;
/** The longest draft that is sent. Longer is abandoned, never cut. */
export const DRAFT_MAX = 2000;

const isId = isCommentId;
const isTime = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

// ——— ports (none has a production implementation) ———

/** One comment as a source read it. Its `text` is untrusted: it is drafted from and hashed, nothing else. */
export interface Candidate {
  postId: string;
  postAuthorId: string;
  commentId: string;
  /** The comment's parent: the post itself, for a top-level comment. */
  parentId: string;
  commentAuthorId: string;
  /** When the comment was made, by the source. */
  createdAt: number;
  /** When the source read it. */
  observedAt: number;
  text: string;
}
export interface SourcePort {
  list(): Promise<{ ok: true; items: unknown[] } | { ok: false }>;
  /** The one comment again, read now. */
  recheck(postId: string, commentId: string): Promise<{ ok: true; item: unknown } | { ok: false }>;
}
export interface DraftPort {
  /** The comment is given as data. What comes back is only ever sent as text. */
  draft(comment: Readonly<Candidate>): Promise<{ ok: true; text: unknown } | { ok: false }>;
}
export interface SendPort {
  /** `key` is the claim's own key: an adapter may use it to refuse a repeat. */
  send(target: { postId: string; commentId: string }, text: string, key: string): Promise<{ kind: "sent"; replyId?: unknown } | { kind: "not-sent" } | { kind: "uncertain" }>;
}
export interface Reply {
  replyId: string;
  parentId: string;
  authorId: string;
  text: string;
}
export interface ReadbackPort {
  /** Every reply under this comment, read now. */
  replies(postId: string, commentId: string): Promise<{ ok: true; items: unknown[] } | { ok: false }>;
}
export interface AutoreplyDeps {
  sql: Sql;
  /** Whose coordinator this is. Only the owner's runs. */
  person: string;
  clock: () => number;
  /** The owner's handled ledger IDs, read now (StateHost.handledList). A throw stops the run. */
  handled: () => Promise<ReadonlySet<string>>;
  source: SourcePort;
  drafter: DraftPort;
  sender: SendPort;
  readback: ReadbackPort;
}

// ——— storage ———

/** Every statement's cursor is read with toArray(), which is what runs it (the Sql contract, lib/transcript.ts). */
export function autoreplySchema(sql: Sql): void {
  sql
    .exec(
      "CREATE TABLE IF NOT EXISTS fb_autoreply_config (person TEXT PRIMARY KEY, enabled INTEGER NOT NULL, since INTEGER NOT NULL, page_id TEXT NOT NULL, post_ids TEXT NOT NULL, at INTEGER NOT NULL)",
    )
    .toArray();
  // One row per person: how many times it has been turned on. Never reset, never moved back.
  sql.exec("CREATE TABLE IF NOT EXISTS fb_autoreply_enables (person TEXT PRIMARY KEY, gen INTEGER NOT NULL)").toArray();
  sql
    .exec(
      "CREATE TABLE IF NOT EXISTS fb_autoreply (person TEXT NOT NULL, comment_id TEXT NOT NULL, post_id TEXT NOT NULL, created_at INTEGER NOT NULL, comment_hash TEXT NOT NULL, " +
        "state TEXT NOT NULL, reason TEXT, draft_hash TEXT, before_ids TEXT, reply_id TEXT, at INTEGER NOT NULL, PRIMARY KEY (person, comment_id))",
    )
    .toArray();
}

/** States a claim can be in. The last four are settled; only "verified" says a reply is there. */
export type ClaimState = "claimed" | "sending" | "unresolved" | "verified" | "abandoned" | "settled-by-owner";

export interface Config {
  enabled: boolean;
  since: number;
  pageId: string;
  postIds: string[];
  /**
   * Which enable this is: 1 for the first, one more for each after, for
   * good. Two enables never share one, whatever the clock did, so anything
   * keyed by it (the scheduler's baseline) belongs to exactly one enable.
   */
  gen: number;
}

/** An enable generation: a safe integer, 1 or more. */
const isGen = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;

/**
 * The config, read strictly. Anything not exactly what enable() wrote reads
 * as off, including a config with no enable generation beside it (one
 * written before generations existed): it must be turned on again.
 */
export function readConfig(sql: Sql, person: string): Config | null {
  autoreplySchema(sql);
  const row = sql.exec("SELECT enabled, since, page_id, post_ids FROM fb_autoreply_config WHERE person = ?", person).toArray()[0];
  if (!row) return null;
  const g = sql.exec("SELECT gen FROM fb_autoreply_enables WHERE person = ?", person).toArray()[0];
  if (!g || !isGen(g.gen)) return null;
  let posts: unknown;
  try {
    posts = JSON.parse(String(row.post_ids));
  } catch {
    return null;
  }
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  if (!isTime(row.since) || !isId(row.page_id)) return null;
  if (!Array.isArray(posts) || posts.length === 0 || posts.length > POSTS_MAX || !posts.every(isId) || new Set(posts).size !== posts.length) return null;
  return { enabled: row.enabled === 1, since: row.since, pageId: row.page_id, postIds: posts, gen: g.gen };
}

/**
 * Turn it on, for the owner only, for exactly these posts of exactly this
 * page. The cutoff is now (or the last cutoff, if the clock went back): no
 * comment made at or before it is ever replied to. Every call, while on or
 * off, takes the next enable generation; if that cannot be read or would
 * overflow, nothing is written and it stays as it was.
 */
export function enable(sql: Sql, person: string, opts: { pageId: unknown; postIds: unknown }, now: number): { ok: true; since: number } | { ok: false; error: string } {
  if (person !== OWNER) return { ok: false, error: "only the owner may turn on Facebook replies" };
  if (!isTime(now)) return { ok: false, error: "no time to start from" };
  if (!isId(opts.pageId)) return { ok: false, error: "give the page's numeric ID" };
  const posts = opts.postIds;
  if (!Array.isArray(posts) || posts.length === 0) return { ok: false, error: "list the posts to reply under: none is assumed" };
  if (posts.length > POSTS_MAX) return { ok: false, error: `at most ${POSTS_MAX} posts` };
  if (!posts.every(isId) || new Set(posts).size !== posts.length) return { ok: false, error: "each post is a numeric ID, once" };
  autoreplySchema(sql);
  const g = sql.exec("SELECT gen FROM fb_autoreply_enables WHERE person = ?", person).toArray()[0];
  if (g && !isGen(g.gen)) return { ok: false, error: "the enable count cannot be read; not turned on" };
  const prev = g ? (g.gen as number) : 0;
  const gen = prev + 1;
  if (!Number.isSafeInteger(gen)) return { ok: false, error: "the enable count is used up; not turned on" };
  const old = sql.exec("SELECT since FROM fb_autoreply_config WHERE person = ?", person).toArray()[0];
  const oldSince = old?.since;
  const since = Math.max(now, isTime(oldSince) ? oldSince : 0);
  // The generation moves only from the value just read: a write that finds another stops here, unwritten.
  const bumped = g
    ? sql.exec("UPDATE fb_autoreply_enables SET gen = ? WHERE person = ? AND gen = ? RETURNING gen", gen, person, prev).toArray()
    : sql.exec("INSERT INTO fb_autoreply_enables (person, gen) VALUES (?, ?) ON CONFLICT (person) DO NOTHING RETURNING gen", person, gen).toArray();
  if (bumped.length !== 1) return { ok: false, error: "the enable count moved; not turned on" };
  sql
    .exec(
      "INSERT INTO fb_autoreply_config (person, enabled, since, page_id, post_ids, at) VALUES (?, 1, ?, ?, ?, ?) " +
        "ON CONFLICT (person) DO UPDATE SET enabled = 1, since = excluded.since, page_id = excluded.page_id, post_ids = excluded.post_ids, at = excluded.at",
      person,
      since,
      opts.pageId,
      JSON.stringify(posts),
      now,
    )
    .toArray();
  return { ok: true, since };
}

/** Turn it off. Always allowed; a run in flight checks again before it sends. */
export function disable(sql: Sql, person: string, now: number): void {
  autoreplySchema(sql);
  sql.exec("UPDATE fb_autoreply_config SET enabled = 0, at = ? WHERE person = ?", now, person).toArray();
}

export interface Claim {
  commentId: string;
  postId: string;
  state: ClaimState;
  reason: string | null;
  replyId: string | null;
  at: number;
}
export function claims(sql: Sql, person: string): Claim[] {
  autoreplySchema(sql);
  return sql
    .exec("SELECT comment_id, post_id, state, reason, reply_id, at FROM fb_autoreply WHERE person = ? ORDER BY at, comment_id", person)
    .toArray()
    .map((r) => ({ commentId: String(r.comment_id), postId: String(r.post_id), state: r.state as ClaimState, reason: (r.reason as string | null) ?? null, replyId: (r.reply_id as string | null) ?? null, at: Number(r.at) }));
}

/**
 * The owner settles an open claim by hand, having looked. It stays claimed
 * for good: settling never makes a comment sendable again.
 */
export function settleByOwner(sql: Sql, person: string, commentId: string, now: number): boolean {
  if (person !== OWNER || !isId(commentId)) return false;
  autoreplySchema(sql);
  const r = sql
    .exec(
      "UPDATE fb_autoreply SET state = 'settled-by-owner', reason = 'settled by the owner', at = ? WHERE person = ? AND comment_id = ? AND state IN ('claimed','sending','unresolved') RETURNING state",
      now,
      person,
      commentId,
    )
    .toArray();
  return r.length === 1;
}

/** Moves a claim from one state to the next, or throws: a claim not where it was left is never sent for. */
function move(sql: Sql, person: string, id: string, from: ClaimState, to: ClaimState, now: number, extra: { reason?: string; draftHash?: string; beforeIds?: string; replyId?: string } = {}): void {
  const r = sql
    .exec(
      "UPDATE fb_autoreply SET state = ?, at = ?, reason = COALESCE(?, reason), draft_hash = COALESCE(?, draft_hash), before_ids = COALESCE(?, before_ids), reply_id = COALESCE(?, reply_id) " +
        "WHERE person = ? AND comment_id = ? AND state = ? RETURNING state",
      to,
      now,
      extra.reason ?? null,
      extra.draftHash ?? null,
      extra.beforeIds ?? null,
      extra.replyId ?? null,
      person,
      id,
      from,
    )
    .toArray();
  if (r.length !== 1) throw new Error(`facebook autoreply: claim ${id} was not ${from}; nothing sent`);
}

// ——— reading what ports give ———

/** A candidate exactly as the shape says, or null. Extra fields are dropped; nothing in them is read. */
export function readCandidate(v: unknown): Candidate | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const c = v as Record<string, unknown>;
  if (!isId(c.postId) || !isId(c.postAuthorId) || !isId(c.commentId) || !isId(c.parentId) || !isId(c.commentAuthorId)) return null;
  if (!isTime(c.createdAt) || !isTime(c.observedAt) || typeof c.text !== "string") return null;
  return { postId: c.postId, postAuthorId: c.postAuthorId, commentId: c.commentId, parentId: c.parentId, commentAuthorId: c.commentAuthorId, createdAt: c.createdAt, observedAt: c.observedAt, text: c.text };
}

function readReply(v: unknown): Reply | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (!isId(r.replyId) || !isId(r.parentId) || !isId(r.authorId) || typeof r.text !== "string") return null;
  return { replyId: r.replyId, parentId: r.parentId, authorId: r.authorId, text: r.text };
}

/** Every reply, read strictly, all under `parent`, none twice; or null. */
function readReplies(items: unknown, parent: string): Reply[] | null {
  if (!Array.isArray(items) || items.length > CANDIDATES_MAX) return null;
  const out: Reply[] = [];
  const seen = new Set<string>();
  for (const v of items) {
    const r = readReply(v);
    if (!r || r.parentId !== parent || seen.has(r.replyId)) return null;
    seen.add(r.replyId);
    out.push(r);
  }
  return out;
}

/** Why this candidate is not one to reply to now, or null if it is. */
export function ineligible(c: Candidate, cfg: Config, now: number): string | null {
  if (!cfg.postIds.includes(c.postId)) return "not a listed post";
  if (c.postAuthorId !== cfg.pageId) return "not the page's post";
  if (c.parentId !== c.postId) return "not a top-level comment on the post";
  if (c.commentAuthorId === cfg.pageId) return "the page's own comment";
  if (c.commentId === c.postId) return "a comment cannot be its post";
  if (c.createdAt <= cfg.since) return "made before replies were turned on";
  if (c.createdAt > c.observedAt) return "made after it was read";
  if (c.observedAt > now) return "read in the future";
  if (now - c.observedAt > FRESH_MS) return "read too long ago";
  if (now - c.createdAt > MAX_AGE_MS) return "too old";
  return null;
}

const sameTarget = (a: Candidate, b: Candidate): boolean =>
  a.postId === b.postId && a.postAuthorId === b.postAuthorId && a.commentId === b.commentId && a.parentId === b.parentId && a.commentAuthorId === b.commentAuthorId && a.createdAt === b.createdAt;

async function hash(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A draft that may be sent, or null. Only its shape is checked: it is never read for meaning. */
function readDraft(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (!v.trim() || v.length > DRAFT_MAX) return null;
  for (const ch of v) {
    const n = ch.codePointAt(0)!;
    // Control characters but the line break, and the two Unicode line and paragraph separators.
    if ((n < 0x20 && n !== 0x0a) || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029) return null;
  }
  return v;
}

// ——— the run ———

export type RunResult =
  | { outcome: "refused"; reason: string }
  | { outcome: "disabled" }
  | { outcome: "halted"; open: string[] }
  | { outcome: "nothing"; reason?: string }
  | { outcome: "abandoned"; commentId: string; reason: string }
  | { outcome: "unresolved"; commentId: string; reason: string }
  | { outcome: "verified"; commentId: string; replyId: string };

const openClaims = (sql: Sql, person: string): string[] =>
  sql
    .exec("SELECT comment_id FROM fb_autoreply WHERE person = ? AND state IN ('claimed','sending','unresolved') ORDER BY comment_id", person)
    .toArray()
    .map((r) => String(r.comment_id));

/**
 * One pass: at most one comment claimed, at most one send. Every check is
 * made again after every wait, and a failed one before the send abandons
 * the claim unsent; after the send nothing is retried.
 */
export async function runOnce(d: AutoreplyDeps): Promise<RunResult> {
  if (d.person !== OWNER) return { outcome: "refused", reason: "only the owner's coordinator runs" };
  const { sql, person } = d;
  autoreplySchema(sql);
  // The enable this run belongs to. Turned off and on again, or changed, during the run, and it is not this one's.
  const cfg0 = readConfig(sql, person);
  if (!cfg0?.enabled) return { outcome: "disabled" };
  const open0 = openClaims(sql, person);
  if (open0.length) return { outcome: "halted", open: open0 };

  const handled0 = await d.handled();
  const listed = await d.source.list();
  if (!listed.ok || !Array.isArray(listed.items) || listed.items.length > CANDIDATES_MAX) return { outcome: "nothing", reason: "the source could not be read" };
  // A comment listed twice, in two spellings, is not one to choose between: both are dropped.
  const parsed = listed.items.map(readCandidate).filter((c): c is Candidate => c !== null);
  const counts = new Map<string, number>();
  for (const c of parsed) counts.set(c.commentId, (counts.get(c.commentId) ?? 0) + 1);
  const hashed: [Candidate, string][] = [];
  for (const c of parsed) if (counts.get(c.commentId) === 1) hashed.push([c, await hash(c.text)]);

  // From here to the claim, no await: config, open claims and the claim itself are one synchronous step
  // (and the claim's own statement checks the first two again).
  const cfg = readConfig(sql, person);
  if (!cfg?.enabled) return { outcome: "disabled" };
  if (cfg.gen !== cfg0.gen) return { outcome: "nothing", reason: "turned off and on, or changed, during the run" };
  const open1 = openClaims(sql, person);
  if (open1.length) return { outcome: "halted", open: open1 };
  const now = d.clock();
  let picked: [Candidate, string] | null = null;
  for (const [c, h] of hashed) {
    if (handled0.has(c.commentId) || ineligible(c, cfg, now)) continue;
    if (sql.exec("SELECT 1 FROM fb_autoreply WHERE person = ? AND comment_id = ?", person, c.commentId).toArray().length) continue;
    picked = [c, h];
    break;
  }
  if (!picked) return { outcome: "nothing" };
  const [target, commentHash] = picked;
  const claimed = sql
    .exec(
      "INSERT INTO fb_autoreply (person, comment_id, post_id, created_at, comment_hash, state, at) " +
        "SELECT ?, ?, ?, ?, ?, 'claimed', ? WHERE NOT EXISTS (SELECT 1 FROM fb_autoreply WHERE person = ? AND state IN ('claimed','sending','unresolved')) " +
        "AND EXISTS (SELECT 1 FROM fb_autoreply_config WHERE person = ? AND enabled = 1) " +
        "AND EXISTS (SELECT 1 FROM fb_autoreply_enables WHERE person = ? AND gen = ?) " +
        "ON CONFLICT DO NOTHING RETURNING comment_id",
      person,
      target.commentId,
      target.postId,
      target.createdAt,
      commentHash,
      d.clock(),
      person,
      person,
      person,
      cfg0.gen,
    )
    .toArray();
  if (claimed.length !== 1) return { outcome: "nothing", reason: "claimed elsewhere, or stopped" };
  const id = target.commentId;
  const abandon = (reason: string): RunResult => {
    move(sql, person, id, "claimed", "abandoned", d.clock(), { reason });
    return { outcome: "abandoned", commentId: id, reason };
  };

  // Before the send: any failure abandons, unsent.
  let text: string | null;
  try {
    const drafted = await d.drafter.draft(Object.freeze({ ...target }));
    text = drafted.ok ? readDraft(drafted.text) : null;
  } catch {
    text = null;
  }
  if (text === null) return abandon("no draft that may be sent");

  let again: Candidate | null = null;
  try {
    const r = await d.source.recheck(target.postId, id);
    again = r.ok ? readCandidate(r.item) : null;
  } catch {
    again = null;
  }
  if (!again) return abandon("the comment could not be read again");
  if (!sameTarget(target, again) || (await hash(again.text)) !== commentHash) return abandon("the comment changed");

  let before: Reply[] | null = null;
  try {
    const r = await d.readback.replies(target.postId, id);
    before = r.ok ? readReplies(r.items, id) : null;
  } catch {
    before = null;
  }
  if (!before) return abandon("the replies under it could not be read before sending");

  let handled1: ReadonlySet<string>;
  try {
    handled1 = await d.handled();
  } catch {
    return abandon("the handled ledger could not be read before sending");
  }
  const draftHash = await hash(text);

  // The last gate, with no await between it and the move to "sending".
  const cfg2 = readConfig(sql, person);
  if (!cfg2?.enabled) return abandon("turned off before sending");
  if (cfg2.gen !== cfg0.gen) return abandon("turned off and on, or changed, before sending");
  if (handled1.has(id)) return abandon("marked handled by the owner");
  if (before.some((r) => r.authorId === cfg2.pageId)) return abandon("the page has already replied");
  const why = ineligible(again, cfg2, d.clock());
  if (why) return abandon(why);
  move(sql, person, id, "claimed", "sending", d.clock(), { draftHash, beforeIds: JSON.stringify(before.map((r) => r.replyId)) });

  // Sent, or perhaps sent: from here nothing is retried, and anything short of an exact readback is unresolved.
  const unresolved = (reason: string, replyId?: string): RunResult => {
    move(sql, person, id, "sending", "unresolved", d.clock(), { reason, ...(replyId ? { replyId } : {}) });
    return { outcome: "unresolved", commentId: id, reason };
  };
  let sent: Awaited<ReturnType<SendPort["send"]>> | null;
  try {
    sent = await d.sender.send({ postId: target.postId, commentId: id }, text, `fb-autoreply:${person}:${id}`);
  } catch {
    sent = null;
  }
  if (!sent || sent.kind !== "sent") return unresolved(sent?.kind === "not-sent" ? "the sender said not sent; not checked" : "the send's outcome is not known");
  const claimedId = sent.replyId;
  if (!isId(claimedId) || claimedId === id || before.some((r) => r.replyId === claimedId)) return unresolved("the send gave no new reply ID");
  const replyId = claimedId;

  let read: Reply[] | null = null;
  try {
    const r = await d.readback.replies(target.postId, id);
    read = r.ok ? readReplies(r.items, id) : null;
  } catch {
    read = null;
  }
  if (!read) return unresolved("the readback failed", replyId);
  const after = read;
  const was = new Set(before.map((r) => r.replyId));
  const fresh = after.filter((r) => !was.has(r.replyId) && r.authorId === cfg2.pageId);
  if (fresh.length !== 1) return unresolved(fresh.length ? "more than one new reply by the page" : "no new reply by the page", replyId);
  const r = fresh[0]!;
  if (r.replyId !== replyId) return unresolved("the new reply is not the one the send reported", replyId);
  if (r.parentId !== id) return unresolved("the new reply is not under the comment", replyId);
  if (r.text !== text) return unresolved("the new reply's words are not the draft's", replyId);
  if (!before.every((b) => after.some((a) => a.replyId === b.replyId))) return unresolved("replies seen before sending are gone", replyId);
  move(sql, person, id, "sending", "verified", d.clock(), { reason: "read back under the comment", replyId });
  return { outcome: "verified", commentId: id, replyId };
}
