/**
 * A read-only Facebook source for the replies scheduler: its adapter port
 * (probe, list, recheck), read from the browser Jarvis drives, through the
 * same production transport as the diagnostics (lib/browser.ts
 * browserPeekTab: one Runtime.evaluate on the tab already in front, then that
 * tab listed again and required to be the same tab at the same address).
 *
 * What it reads, and only that, each method in one synchronous evaluation:
 *   - the page's own checks and its structured comment rows, by
 *     ROUTING_SCRIPT (lib/facebook-targets.ts), unchanged;
 *   - for list(): the one visible notifications panel open over that same
 *     document (NOTICES_PANEL), and only each visible link's address in it.
 *     No unread mark, style, relative time, notice word or label is read, so
 *     none can feed anything;
 *   - what SourceContracts give, where a contract exists.
 * Then the address is checked again. Nothing is pressed, typed, focused,
 * scrolled, navigated, opened, reloaded or stored; there is no input method
 * here at all. Page words leave this file only as an item's `text`, and only
 * once every contract below exists.
 *
 * The binding (list): the front tab is on one exact thread (linkOf's keys);
 * a notice names a comment on exactly that thread; no other notice names that
 * comment (as itself, or as a reply's parent); and that comment is one of
 * ROUTING_SCRIPT's structured rows (its own link, its own Reply button). A
 * comment notice is not a reply notice, and its structured row has no
 * reply_comment_id link: so its parent is taken to be the post. That is the
 * only fact derived here from links.
 *
 * What is not known, and is never guessed, defaulted or read from unread
 * marks, list order or relative times: which page the browser acts as, who
 * owns the post, who wrote the comment and when, which of the row's words are
 * the comment, and whether the panel shows every notification back to a
 * given time. Each is a contract: in-page code reviewed against a cleaned
 * fixture of the real page, with a test. In production every one is null
 * (SOURCE_CONTRACTS), so probe() refuses "acting-page-unverified" and list()
 * and recheck() refuse "ownership-unverified" after the binding is read: the
 * scheduler never gets a candidate, takes no baseline and sends nothing.
 *
 * The notifications panel selector itself (NOTICES_PANEL) has not been
 * checked against a fixture of the real page either. It can only fail closed
 * ("no-notifications-surface"); a page where it matches something else still
 * yields nothing while the contracts are null.
 *
 * Every answer is `{ ok: true, ... }` or `{ ok: false, refused, side,
 * unverified, evidence }`: a fixed word from SOURCE_REASONS, who said so, the
 * names of the contracts missing, and counts. Never an ID or a word of the
 * page in a refusal.
 */
import { browserPeekTab, type BrowserDeps } from "./browser.ts";
import { FB_ORIGIN, IN_PAGE_REASONS, MAX_ROWS, ROUTING_SCRIPT, readRoutingAnswer } from "./facebook-targets.ts";
import { NOTICES_MAX, linkOf, postKeyOfThread, type Link } from "./facebook-notification-proof.ts";
import { isCommentId, isPostKey } from "./handled.ts";

/**
 * What only the real page's markup can say, none of it yet checked against
 * it. Each is the source of one function, run in the page inside this file's
 * own checks; its answer is read strictly here, and decides nothing itself.
 *
 *   actingPage()            → the numeric ID of the page the session acts as
 *   postOwner()             → the numeric ID of the owner of the thread's post
 *   commentAuthor(row, id)  → the numeric ID of the comment's author
 *   commentTime(row, id)    → when the comment was made, ms since the epoch
 *   commentText(row, id)    → the comment's own words
 *   coverage(panel)         → { complete, from }: the panel shows every
 *                             notification since `from` (ms), or not
 *
 * `row` is the comment's structured row, found afresh by its number; `panel`
 * is the notifications panel read. null: not verified, and refused.
 */
export interface SourceContracts {
  readonly actingPage: string | null;
  readonly postOwner: string | null;
  readonly commentAuthor: string | null;
  readonly commentTime: string | null;
  readonly commentText: string | null;
  readonly coverage: string | null;
}
export type ContractName = keyof SourceContracts;
const CONTRACT_NAMES: readonly ContractName[] = ["actingPage", "postOwner", "commentAuthor", "commentTime", "commentText", "coverage"];

/**
 * The production contracts: none. Replacing any is a reviewed code change,
 * with a cleaned fixture of the real page beside its test. There is no flag,
 * setting or stored value that stands in for one.
 */
export const SOURCE_CONTRACTS: SourceContracts = Object.freeze({ actingPage: null, postOwner: null, commentAuthor: null, commentTime: null, commentText: null, coverage: null });

/** The notifications panel: exactly one, visible, open over the document read. Not yet checked against a real-page fixture. */
export const NOTICES_PANEL = '[role="dialog"][aria-label="Notifications"]';

/** The longest answer read from a page. */
const ANSWER_MAX = 1_000_000;
/** The longest notice address kept; longer reads as unsafe. */
const HREF_MAX = 2048;
/** The longest comment words taken. Longer is unreadable, never cut. */
export const TEXT_MAX = 8000;

/** Said by the browser's side: browserPeekTab's reasons. */
const BROWSER_SIDE = ["browser-unreachable", "no-tab", "off-origin", "no-answer", "tab-changed"] as const;
/** What this file's in-page script may stop with, beyond ROUTING_SCRIPT's own. */
const OWN_PAGE_STOPS = ["no-notifications-surface", "many-notifications-surfaces", "too-many-notices"] as const;
const PAGE_STOPS: readonly string[] = [...IN_PAGE_REASONS, ...OWN_PAGE_STOPS];
/** What the links and rows show, or fail to. */
const EVIDENCE = [
  "bad-request",
  "landing-unsupported-thread",
  "challenge-notice",
  "ambiguous-comment",
  "not-structured",
  "wrong-thread",
  "wrong-comment",
  "post-id-not-numeric",
] as const;
/** A contract missing, or answering what cannot be read. */
const CONTRACT_REASONS = [
  "acting-page-unverified",
  "acting-page-unreadable",
  "ownership-unverified",
  "ownership-unreadable",
  "comment-author-unverified",
  "comment-author-unreadable",
  "comment-time-unverified",
  "comment-time-unreadable",
  "comment-text-unverified",
  "comment-text-unreadable",
  "coverage-unverified",
  "coverage-unreadable",
] as const;

/** Every word this source refuses with. Anything else it never says. */
export const SOURCE_REASONS: readonly string[] = [...new Set<string>([...BROWSER_SIDE, ...PAGE_STOPS, "unreadable", ...EVIDENCE, ...CONTRACT_REASONS])];
export type SourceReason = (typeof BROWSER_SIDE)[number] | (typeof IN_PAGE_REASONS)[number] | (typeof OWN_PAGE_STOPS)[number] | "unreadable" | (typeof EVIDENCE)[number] | (typeof CONTRACT_REASONS)[number];

/** Counts only: what the panel's links were, and how many rows were structured. */
export interface SourceEvidence {
  notices: number;
  /** Comment notices on the front tab's thread, each bound to a structured row. */
  bound: number;
  /** Comment notices on another thread, or one not known exactly. */
  offThread: number;
  replies: number;
  unsafe: number;
  structured: number;
}

export interface SourceRefusal {
  ok: false;
  refused: SourceReason;
  side: "request" | "browser" | "page" | "evidence" | "contract";
  /** The contracts this call needs that are null. */
  unverified: ContractName[];
  evidence: SourceEvidence | null;
}

export interface SourceItem {
  postId: string;
  postAuthorId: string;
  commentId: string;
  parentId: string;
  commentAuthorId: string;
  createdAt: number;
  observedAt: number;
  text: string;
}

export interface FacebookSource {
  probe(): Promise<{ ok: true; pageId: string; observedAt: number } | SourceRefusal>;
  list(): Promise<{ ok: true; items: SourceItem[]; coverage: { complete: boolean; from: number }; evidence: SourceEvidence } | SourceRefusal>;
  recheck(postId: string, commentId: string): Promise<{ ok: true; item: SourceItem } | SourceRefusal>;
}

// ——— in the page ———

type Kind = "probe" | "list" | "recheck";

/**
 * One synchronous script. ROUTING_SCRIPT first, exactly as it is (its own
 * frame, origin, sign-in, loading and address checks); its refusal is passed
 * on as it said it. Then, for list(), the notices panel; then the contracts
 * that exist, each in a try; then the address again. Written without a
 * backslash. `only`: the one comment recheck() reads.
 */
export function sourceScript(kind: Kind, c: SourceContracts, only: string | null = null): string {
  const call = (src: string | null, args: string): string => (src === null ? "null" : `safe(() => (${src})(${args}))`);
  const listing = kind === "list";
  const want = kind === "recheck" ? JSON.stringify(only === null ? [] : [only]) : listing ? "ids.filter((id) => named.has(id))" : "[]";
  return `(() => { /*fb-source:${kind}*/
  const ORIGIN = ${JSON.stringify(FB_ORIGIN)};
  const stop = (reason) => JSON.stringify({ v: 1, ok: false, reason });
  try {
    const at = String(location.href);
    const routing = ${ROUTING_SCRIPT};
    let read = null;
    try { read = JSON.parse(routing); } catch (e) { return stop("page-error"); }
    if (!read || read.ok !== true) return routing;
    if (String(location.href) !== at) return stop("navigated");
    const ids = Array.isArray(read.ids) ? read.ids : [];
    const safe = (f) => { try { const v = f(); return v === undefined ? null : v; } catch (e) { return null; } };
    const shown = (e) => {
      if (e.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
      const s = getComputedStyle(e);
      const b = e.getBoundingClientRect();
      return s.display !== "none" && s.visibility === "visible" && Number(s.opacity) !== 0 && b.width >= 2 && b.height >= 2;
    };
    const WHOLE = 'article, [role="article"]';
    const rowOf = (id) => {
      const rows = [];
      for (const r of document.querySelectorAll('[role="article"][aria-label]')) {
        if (!String(r.getAttribute("aria-label") || "").trim()) continue;
        for (const a of r.querySelectorAll("a[href]")) {
          let u;
          try { u = new URL(String(a.getAttribute("href") || ""), at); } catch (e) { continue; }
          if (u.origin !== ORIGIN || u.searchParams.has("reply_comment_id")) continue;
          const n = u.searchParams.getAll("comment_id");
          if (n.length === 1 && n[0] === id && a.closest(WHOLE) === r) { rows.push(r); break; }
        }
      }
      return rows.length === 1 ? rows[0] : null;
    };
    let notices = null;
    let panel = null;
    const named = new Set();${
      listing
        ? `
    const panels = [];
    for (const p of document.querySelectorAll('${NOTICES_PANEL}')) if (shown(p)) panels.push(p);
    if (!panels.length) return stop("no-notifications-surface");
    if (panels.length > 1) return stop("many-notifications-surfaces");
    panel = panels[0];
    notices = [];
    for (const a of panel.querySelectorAll("a[href]")) {
      if (!shown(a)) continue;
      if (notices.length >= ${NOTICES_MAX}) return stop("too-many-notices");
      let u = null;
      try { u = new URL(String(a.getAttribute("href") || ""), at); } catch (e) { u = null; }
      notices.push(u && u.href.length <= ${HREF_MAX} ? u.href : "");
      if (u && u.origin === ORIGIN) for (const v of u.searchParams.getAll("comment_id")) named.add(String(v).trim());
    }`
        : ""
    }
    const comments = ${want}.map((id) => {
      const row = rowOf(id);
      if (!row) return { id, row: false, author: null, time: null, text: null };
      return { id, row: true, author: ${call(c.commentAuthor, "row, id")}, time: ${call(c.commentTime, "row, id")}, text: ${call(c.commentText, "row, id")} };
    });
    const facts = {
      page: ${kind === "probe" ? call(c.actingPage, "") : "null"},
      owner: ${kind === "probe" ? "null" : call(c.postOwner, "")},
      comments,
      coverage: ${listing ? call(c.coverage, "panel") : "null"},
    };
    if (String(location.href) !== at) return stop("navigated");
    return JSON.stringify({ v: 1, ok: true, href: at, routing, notices, facts });
  } catch (e) {
    return stop("page-error");
  }
})()`;
}

// ——— reading what the page answered ———

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};
const isTime = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

interface CommentFacts {
  id: string;
  row: boolean;
  author: unknown;
  time: unknown;
  text: unknown;
}
interface Answer {
  href: string;
  ids: string[];
  structured: number;
  notices: string[] | null;
  page: unknown;
  owner: unknown;
  comments: CommentFacts[];
  coverage: unknown;
}

/** The script's answer, read strictly: its shape exactly, or a page refusal, or "unreadable". */
export function readSourceAnswer(raw: unknown, kind: Kind): { ok: true; a: Answer } | { ok: false; reason: SourceReason } {
  const unreadable = { ok: false, reason: "unreadable" } as const;
  if (typeof raw !== "string" || raw.length > ANSWER_MAX) return unreadable;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return unreadable;
  }
  const v = parsed;
  if (!plain(v) || v.v !== 1) return unreadable;
  if (v.ok === false) {
    const said = v.reason;
    const why = PAGE_STOPS.find((r) => r === said);
    return keysAre(v, ["v", "ok", "reason"]) && why ? { ok: false, reason: why as SourceReason } : unreadable;
  }
  if (v.ok !== true || !keysAre(v, ["v", "ok", "href", "routing", "notices", "facts"]) || typeof v.href !== "string") return unreadable;
  const r = readRoutingAnswer(v.routing);
  if ("refused" in r) return unreadable;
  let notices: string[] | null = null;
  if (kind === "list") {
    const n = v.notices;
    if (!Array.isArray(n) || n.length > NOTICES_MAX || !n.every((s) => typeof s === "string" && s.length <= HREF_MAX)) return unreadable;
    notices = [...n];
  } else if (v.notices !== null) return unreadable;
  const f = v.facts;
  if (!plain(f) || !keysAre(f, ["page", "owner", "comments", "coverage"]) || !Array.isArray(f.comments) || f.comments.length > MAX_ROWS) return unreadable;
  const comments: CommentFacts[] = [];
  for (const x of f.comments) {
    if (!plain(x) || !keysAre(x, ["id", "row", "author", "time", "text"]) || !isCommentId(x.id) || typeof x.row !== "boolean") return unreadable;
    comments.push({ id: x.id, row: x.row, author: x.author, time: x.time, text: x.text });
  }
  return { ok: true, a: { href: v.href, ids: r.ids, structured: r.structured, notices, page: f.page, owner: f.owner, comments, coverage: f.coverage } };
}

// ——— the source ———

/** Where the front tab is: one exact thread, or why not. Also the one-shot observation's (lib/facebook-observe.ts). */
export function landing(href: string): { thread: string; link: Link } | { off: SourceReason } {
  const l = linkOf(href);
  if (l.kind === "challenge") return { off: "auth-or-checkpoint" };
  if (l.kind === "unsafe") return { off: "off-origin" };
  if (l.kind !== "comment" && l.kind !== "unrelated") return { off: "landing-unsupported-thread" };
  if (l.thread === null) return { off: "landing-unsupported-thread" };
  return { thread: l.thread, link: l };
}

/** The comment numbers a link names, one spelling each. Also the one-shot observation's. */
export function namedBy(l: Link): string[] {
  if (l.kind === "comment") return [l.id];
  if (l.kind === "reply" || l.kind === "malformed") return l.named.map((s) => s.replace(/^0+/, ""));
  return [];
}

/**
 * The source over this browser. Reading is always allowed, so this is never
 * null: with a contract missing, the methods refuse with its name. Contracts
 * built at run time are read for exactly their six fields, once, here.
 */
export function facebookSource(browser: BrowserDeps, contracts: SourceContracts, clock: () => number = Date.now): FacebookSource {
  const pick = (k: ContractName): string | null => {
    const s = (contracts as unknown as Record<string, unknown> | null)?.[k];
    return typeof s === "string" && s.trim() ? s : null;
  };
  const c: SourceContracts = Object.freeze({
    actingPage: pick("actingPage"),
    postOwner: pick("postOwner"),
    commentAuthor: pick("commentAuthor"),
    commentTime: pick("commentTime"),
    commentText: pick("commentText"),
    coverage: pick("coverage"),
  });
  const missing = (need: readonly ContractName[]): ContractName[] => need.filter((k) => c[k] === null);
  const NEED: Record<Kind, readonly ContractName[]> = {
    probe: ["actingPage"],
    list: ["postOwner", "commentAuthor", "commentTime", "commentText", "coverage"],
    recheck: ["postOwner", "commentAuthor", "commentTime", "commentText"],
  };
  const refusal = (kind: Kind, refused: SourceReason, side: SourceRefusal["side"], evidence: SourceEvidence | null = null): SourceRefusal => ({ ok: false, refused, side, unverified: missing(NEED[kind]), evidence });

  /** One reading of the front tab, and when it was taken by: never before the reading was in. */
  const read = async (kind: Kind, only: string | null): Promise<{ a: Answer; at: number } | SourceRefusal> => {
    const peek = await browserPeekTab(browser, FB_ORIGIN, sourceScript(kind, c, only));
    if ("refused" in peek) return refusal(kind, peek.refused, "browser");
    const at = clock();
    const got = readSourceAnswer(peek.value, kind);
    if (!got.ok) return refusal(kind, got.reason, "page");
    // The page's own address is the address the tab was listed at, before and after.
    if (got.a.href !== peek.tab.url) return refusal(kind, "navigated", "page");
    return { a: got.a, at };
  };

  /** The facts of one bound comment, in the fixed order; the item, or why not. */
  const itemOf = (kind: Kind, a: Answer, postId: string, owner: string, id: string, at: number, evidence: SourceEvidence | null): SourceItem | SourceRefusal => {
    const f = a.comments.find((x) => x.id === id);
    if (!f || !f.row) return refusal(kind, "not-structured", "evidence", evidence);
    if (!isCommentId(f.author)) return refusal(kind, "comment-author-unreadable", "contract", evidence);
    if (!isTime(f.time)) return refusal(kind, "comment-time-unreadable", "contract", evidence);
    if (typeof f.text !== "string" || f.text.length > TEXT_MAX) return refusal(kind, "comment-text-unreadable", "contract", evidence);
    return { postId, postAuthorId: owner, commentId: id, parentId: postId, commentAuthorId: f.author, createdAt: f.time, observedAt: at, text: f.text };
  };

  /** The contracts a listing or a recheck needs, in order: the first missing is the refusal. */
  const ORDER: [ContractName, SourceReason][] = [
    ["postOwner", "ownership-unverified"],
    ["commentAuthor", "comment-author-unverified"],
    ["commentTime", "comment-time-unverified"],
    ["commentText", "comment-text-unverified"],
    ["coverage", "coverage-unverified"],
  ];
  const firstMissing = (kind: Kind): SourceReason | null => {
    for (const [k, why] of ORDER) if (NEED[kind].includes(k) && c[k] === null) return why;
    return null;
  };

  return {
    probe: async () => {
      const r = await read("probe", null);
      if ("ok" in r) return r;
      if (c.actingPage === null) return refusal("probe", "acting-page-unverified", "contract");
      if (!isCommentId(r.a.page)) return refusal("probe", "acting-page-unreadable", "contract");
      return { ok: true, pageId: r.a.page, observedAt: r.at };
    },

    list: async () => {
      const r = await read("list", null);
      if ("ok" in r) return r;
      const { a, at } = r;
      const land = landing(a.href);
      if ("off" in land) return refusal("list", land.off, land.off === "landing-unsupported-thread" ? "evidence" : "page");
      const links = (a.notices ?? []).map(linkOf);
      const evidence: SourceEvidence = { notices: links.length, bound: 0, offThread: 0, replies: 0, unsafe: 0, structured: a.structured };
      for (const l of links) {
        if (l.kind === "unsafe") evidence.unsafe++;
        else if (l.kind === "reply") evidence.replies++;
        else if (l.kind === "malformed") evidence.offThread++;
        else if (l.kind === "comment" && l.thread !== land.thread) evidence.offThread++;
      }
      if (links.some((l) => l.kind === "challenge")) return refusal("list", "challenge-notice", "evidence", evidence);
      // Every number any notice names, as often as it is named.
      const times = new Map<string, number>();
      for (const l of links) for (const n of namedBy(l)) times.set(n, (times.get(n) ?? 0) + 1);
      const bound: string[] = [];
      for (const l of links) {
        if (l.kind !== "comment" || l.thread !== land.thread) continue;
        if (times.get(l.id) !== 1) return refusal("list", "ambiguous-comment", "evidence", evidence);
        if (!a.ids.includes(l.id)) return refusal("list", "not-structured", "evidence", evidence);
        bound.push(l.id);
      }
      evidence.bound = bound.length;
      // The post's key: its number, or its opaque key in the one pfbid shape seen (postKeyOfThread). Anything else is refused.
      const postId = postKeyOfThread(land.thread);
      if (!isPostKey(postId)) return refusal("list", "post-id-not-numeric", "evidence", evidence);

      const gap = firstMissing("list");
      if (gap) return refusal("list", gap, "contract", evidence);
      if (!isCommentId(a.owner)) return refusal("list", "ownership-unreadable", "contract", evidence);
      const items: SourceItem[] = [];
      for (const id of bound) {
        const it = itemOf("list", a, postId, a.owner, id, at, evidence);
        if ("ok" in it) return it;
        items.push(it);
      }
      const cov = a.coverage;
      if (!plain(cov) || !keysAre(cov, ["complete", "from"]) || typeof cov.complete !== "boolean" || !isTime(cov.from)) return refusal("list", "coverage-unreadable", "contract", evidence);
      // A comment notice that could not be bound here is a comment this listing does not hold: never complete.
      return { ok: true, items, coverage: { complete: cov.complete && evidence.offThread === 0, from: cov.from }, evidence };
    },

    recheck: async (postId, commentId) => {
      if (!isPostKey(postId) || !isCommentId(commentId) || postId === commentId) return refusal("recheck", "bad-request", "request");
      const r = await read("recheck", commentId);
      if ("ok" in r) return r;
      const { a, at } = r;
      const land = landing(a.href);
      if ("off" in land) return refusal("recheck", land.off, land.off === "landing-unsupported-thread" ? "evidence" : "page");
      if (land.link.kind === "comment" && land.link.id !== commentId) return refusal("recheck", "wrong-comment", "evidence");
      if (postKeyOfThread(land.thread) !== postId) return refusal("recheck", "wrong-thread", "evidence");
      if (!a.ids.includes(commentId)) return refusal("recheck", "not-structured", "evidence");
      const gap = firstMissing("recheck");
      if (gap) return refusal("recheck", gap, "contract");
      if (!isCommentId(a.owner)) return refusal("recheck", "ownership-unreadable", "contract");
      const it = itemOf("recheck", a, postId, a.owner, commentId, at, null);
      return "ok" in it ? it : { ok: true, item: it };
    },
  };
}

/** For the tests: the contract names, in the order they are listed. */
export const SOURCE_CONTRACT_NAMES = CONTRACT_NAMES;
