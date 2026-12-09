/**
 * One reply, typed as a person would, under one exact Facebook comment, then
 * looked for again on the page loaded afresh: the auto-reply coordinator's
 * sender (its SendPort, lib/facebook-autoreply.ts). A sender only: no
 * listing, drafter, ledger, claim, route, tool, routine, job or alarm. The
 * coordinator's one claim is the only one; this file reads and writes no
 * storage. Right before its one Send press it asks the coordinator's last
 * gate (`ready`) and presses only on its yes, with no await between.
 *
 * Fail-closed until the real page is known. Two things here follow what the
 * normal Facebook page was seen to do, and are this file's own code, run in
 * the page (COMPOSER, below):
 *
 *   - the reply box Reply opens is a focused textbox (contenteditable,
 *     role="textbox") outside the comment's article, and the smallest element
 *     holding both that article and the box holds no other comment's article
 *     (only replies to this comment) and no other textbox;
 *   - it is posted by that box's own Send / Post comment control: the only one
 *     in that smallest element, enabled, in view, and what a press at its
 *     middle lands on. Never Enter: the tab this file is given cannot press a
 *     key at all.
 *
 * What the page has never been seen to show, in markup checked against a
 * cleaned fixture of the real page, is in `ExactContracts`: whose name the
 * comment shows (the only words the box may hold before typing), and every
 * reply under the comment with its author and whether the acting page wrote
 * it (reply ownership), and that none is collapsed (thread coverage). The
 * production value, EXACT_CONTRACTS, is null, and exactSender() given null is
 * null: there is no sender at all, so nothing is claimed, pressed or typed,
 * and the browser is never asked. There is no flag, setting or stored value
 * that stands in for a contract.
 *
 * The steps, each passing or stopping, in fixed words of this file's only:
 *   request  a post and a comment number; a draft that may be sent, on one line.
 *   tab      the tab already in front, on FB_ORIGIN, at the debugging port
 *            asked (browserExact); ROUTING_SCRIPT reads it, unchanged.
 *   row      the comment is one of that reading's structured rows; then, found
 *            again by its own number, its own Reply button is in view and is
 *            what a press there lands on (a hit test). The tab is on one exact
 *            thread, of exactly the post asked; every later reading is on that
 *            same thread, and names no other comment.
 *   before   no reply box of this row's open; the comment's author's name
 *            read; every reply under it read, none the page's own, copies of
 *            one reply alike.
 *   composer the row found again; Reply pressed once; then exactly one reply
 *            box of this row's, focused, in no other window, holding nothing
 *            or only the author's name and one space (the verified prefix).
 *   typed    the draft typed once; the same box holds exactly prefix + draft,
 *            and its one Send control can be pressed.
 *   submit   the coordinator's last gate asked once, with the reply numbers
 *            seen before; on its yes, and with no await between, that control
 *            pressed once.
 *   receipt  a fixed wait, one reload, then every reply under the row read
 *            afresh: copies of one reply number alike and taken as one;
 *            exactly one new, the page's own, under this comment, with prefix
 *            + draft; and every reply seen before still there.
 *
 * Nothing before Reply is pressed changes the page: "refused". From then to
 * the gate, a stop is "abandoned" (the words may be in the box; nothing was
 * posted), and so is the gate saying no. From the Send press on, a stop is
 * "unresolved": the coordinator keeps its claim open, which stops every later
 * send until the owner settles it. Nothing is retried, before or after: a lost
 * answer to the Send press is not a reason to press it again.
 *
 * What is given back is the outcome, the step, a reason from EXACT_REASONS,
 * how many inputs were sent, and the new reply's number once verified. Never
 * the page's words, the comment's, the author's or the draft's.
 */
import { isCommentId, isPostKey } from "./handled.ts";
import { browserExact, type BrowserDeps, type ExactTab } from "./browser.ts";
import { AUTH_PATHS, FB_ORIGIN, ROUTING_SCRIPT, readRoutingAnswer } from "./facebook-targets.ts";
import { linkOf, postKeyOfThread } from "./facebook-notification-proof.ts";
import { CANDIDATES_MAX, DRAFT_MAX, readDraft, type Ready, type SendPort } from "./facebook-autoreply.ts";

/**
 * What only the real page's markup can say, and has not yet been checked
 * against it. Each is the source of one function, run in the page inside this
 * file's own checks, given the comment's row (found by its number, afresh each
 * time) and that number:
 *
 *   author(row, id) → string | null
 *     the name the comment shows for its author, as a person reads it; the
 *     reply box may hold this, then one space, before anything is typed.
 *   replies(row, id) → { complete, items: [{ id, parent, author, text, own }] }
 *     complete: every reply under this row is on the page (none collapsed);
 *     items:    each reply as shown, a reply shown twice listed twice: its own
 *               number, the comment it is under, who wrote it (any stable
 *               key), its words, and whether the acting page wrote it.
 *
 * They only read, and decide nothing: their answers are read strictly here,
 * and every decision is this file's. Posting is the reply box's own Send
 * control, pressed once; `submit` says so and nothing else may be put there.
 */
export interface ExactContracts {
  readonly author: string;
  readonly replies: string;
  readonly submit: "control";
}

/**
 * The production contracts: none. Whose name the box may hold, whose a reply
 * is, and whether every reply is shown have not been checked against the real
 * page's markup, and there is no cleaned fixture of it here. Replacing this is
 * a reviewed code change, with that fixture beside its test.
 */
export const EXACT_CONTRACTS: ExactContracts | null = null;

/** The words a reply box's own posting control is called by, exactly (its aria-label, or its words when it has none). */
export const SUBMIT_LABELS = ["Send", "Post comment"] as const;

export const EXACT_STEPS = ["request", "tab", "row", "before", "composer", "typed", "submit", "receipt"] as const;
export type ExactStep = (typeof EXACT_STEPS)[number];

/** What the in-page checks may answer. Anything else from a page is "unreadable". */
const PAGE_REASONS = [
  "not-top-frame",
  "off-origin",
  "auth-or-checkpoint",
  "page-loading",
  "no-row",
  "many-rows",
  "navigated",
  "page-error",
  "reply-unclear",
  "reply-unusable",
  "reply-offscreen",
  "reply-covered",
] as const;

/** Why the reply box's Send control cannot be pressed, as the composer reading says. */
const SUBMIT_REASONS = ["submit-unclear", "submit-unusable", "submit-offscreen", "submit-covered"] as const;
type SubmitReason = (typeof SUBMIT_REASONS)[number];

export const EXACT_REASONS = [
  // request
  "bad-post-id",
  "bad-comment-id",
  "bad-draft",
  // tab, and any reading
  "browser-unreachable",
  "no-tab",
  "no-answer",
  "browser-lost",
  "page-would-not-run",
  "unreadable",
  "too-many-candidates",
  "too-many-links",
  ...PAGE_REASONS,
  "unsupported-thread",
  "wrong-thread",
  "wrong-comment",
  "not-structured",
  // before
  "composer-open",
  "author-unclear",
  "replies-incomplete",
  "conflicting-copies",
  "already-replied",
  // composer
  "press-failed",
  "no-composer",
  "many-composers",
  "composer-not-tied",
  "composer-in-other-window",
  "composer-not-empty",
  "composer-not-focused",
  "author-changed",
  // typed
  "type-failed",
  "typed-not-sent",
  // submit
  ...SUBMIT_REASONS,
  "held-back",
  "submit-unacknowledged",
  // receipt
  "reload-failed",
  "no-new-reply",
  "many-new-replies",
  "not-own-reply",
  "words-differ",
  "replies-gone",
  "verified",
] as const;
export type ExactReason = (typeof EXACT_REASONS)[number];

export interface ExactResult {
  /** refused: nothing input. abandoned: input, never posted. unresolved: Send was pressed, or may have been. */
  outcome: "refused" | "abandoned" | "unresolved" | "verified";
  step: ExactStep;
  reason: ExactReason;
  /** Inputs sent to the page: presses of Reply, typings, presses of Send, reloads. An input whose answer was lost is counted. */
  input: { presses: number; typed: number; submits: number; reloads: number };
  /** Only when verified. */
  replyId: string | null;
}

/** The coordinator's SendPort, answering in this file's own steps and reasons. */
export interface ExactSender extends SendPort {
  send(target: { postId: string; commentId: string }, text: string, ready: Ready): Promise<ExactResult>;
}

/**
 * The sender over this browser, or null without every contract: with
 * EXACT_CONTRACTS, always null. A contract built at run time is read for
 * exactly its three fields, once, here.
 */
export function exactSender(browser: BrowserDeps, contracts: ExactContracts | null): ExactSender | null {
  if (!contracts) return null;
  const { author, replies, submit } = contracts;
  if (submit !== "control" || typeof author !== "string" || typeof replies !== "string") return null;
  const c: ExactContracts = Object.freeze({ author, replies, submit });
  return { send: (target, text, ready) => sendExact(browser, c, target, text, ready) };
}

/** How often a reading is taken while waiting for the page. */
export const POLL_MS = 250;
/** How long the composer has to open after Reply is pressed. */
export const COMPOSER_WAIT_MS = 4_000;
/** How long after Send is pressed the page is reloaded. */
export const RECEIPT_WAIT_MS = 3_000;
/** How long the reloaded page has to show the row again. */
export const RELOAD_WAIT_MS = 15_000;
/** The longest answer read from a page. */
const ANSWER_MAX = 1_000_000;
/** The longest words read from a composer or a reply. */
const WORDS_MAX = DRAFT_MAX * 2;
/** The longest author's name or key read from a page. */
const NAME_MAX = 200;

// ——— in the page ———

/**
 * One synchronous script: where the page is, checked first from `location`;
 * then the row, found by the comment's own number (a labelled article whose
 * own link names exactly this comment, and no reply); then `body`, given `row`
 * and `ID`; then the address checked again. Its answer is JSON: a reason from
 * PAGE_REASONS, or the address and what `body` gave. Written without a
 * backslash. `mark` only tells the steps apart in a test's fake browser.
 */
function inPage(mark: string, id: string, body: string): string {
  return `(() => { /*exact:${mark}*/
  const ORIGIN = ${JSON.stringify(FB_ORIGIN)};
  const ID = ${JSON.stringify(id)};
  const stop = (reason) => JSON.stringify({ v: 1, ok: false, reason });
  try {
    if (window.top !== window) return stop("not-top-frame");
    const at = String(location.href);
    if (location.protocol !== "https:" || location.origin !== ORIGIN) return stop("off-origin");
    const path = String(location.pathname).toLowerCase();
    if (${JSON.stringify(AUTH_PATHS)}.some((p) => path === p || path.startsWith(p + "/") || path.startsWith(p + "."))) return stop("auth-or-checkpoint");
    if (document.readyState !== "complete") return stop("page-loading");
    if (document.querySelectorAll('input[type="password"], form[action*="/login"], form[action*="/checkpoint"]').length) return stop("auth-or-checkpoint");
    const WHOLE = 'article, [role="article"]';
    const rows = [];
    for (const r of document.querySelectorAll('[role="article"][aria-label]')) {
      if (!String(r.getAttribute("aria-label") || "").trim()) continue;
      for (const a of r.querySelectorAll("a[href]")) {
        let u;
        try { u = new URL(String(a.getAttribute("href") || ""), at); } catch (e) { continue; }
        if (u.origin !== ORIGIN || u.searchParams.has("reply_comment_id")) continue;
        const ids = u.searchParams.getAll("comment_id");
        if (ids.length === 1 && ids[0] === ID && a.closest(WHOLE) === r) { rows.push(r); break; }
      }
    }
    if (!rows.length) return stop("no-row");
    if (rows.length > 1) return stop("many-rows");
    const row = rows[0];
    const own = (x) => x.closest(WHOLE) === row;
    const point = (b, no) => {
      if (b.disabled === true || b.closest('[disabled], [aria-disabled="true"], [inert], [hidden], [aria-hidden="true"]')) return no + "-unusable";
      const s = getComputedStyle(b);
      const r = b.getBoundingClientRect();
      if (s.pointerEvents === "none" || s.display === "none" || s.visibility !== "visible" || Number(s.opacity) === 0 || !(r.width >= 2 && r.height >= 2)) return no + "-unusable";
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (!(x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)) return no + "-offscreen";
      const hit = document.elementFromPoint(x, y);
      if (!hit || (hit !== b && !b.contains(hit))) return no + "-covered";
      return { x, y };
    };
    const got = (() => {${body}
    })();
    if (String(location.href) !== at || location.origin !== ORIGIN) return stop("navigated");
    if (typeof got === "string") return stop(got);
    return JSON.stringify({ v: 1, ok: true, href: at, got });
  } catch (e) {
    return stop("page-error");
  }
})()`;
}

/**
 * The row's own Reply button, as facebook-targets.ts's structured row has it
 * (one thing called Reply that is the row's, a button called exactly that,
 * not disabled or hidden), in view, and what a press at its middle lands on.
 * Nothing is scrolled: one out of view is the owner's to bring into view.
 */
const LOCATE = `
      const like = [];
      for (const b of row.querySelectorAll('button, [role="button"], a, [role="link"]')) {
        if (!own(b)) continue;
        const said = String(b.textContent || "").trim();
        const label = b.getAttribute("aria-label");
        const called = label === null ? "" : String(label).trim();
        if (said.toLowerCase() === "reply" || called.toLowerCase() === "reply") like.push(b);
      }
      if (like.length !== 1) return "reply-unclear";
      const b = like[0];
      const label = b.getAttribute("aria-label");
      if (!(b.tagName === "BUTTON" || b.getAttribute("role") === "button") || String(b.textContent || "").trim() !== "Reply" || (label !== null && String(label).trim() !== "Reply")) return "reply-unclear";
      return point(b, "reply");`;

/**
 * The row's reply box, as the normal page was seen to have it, and only read.
 *
 * A textbox is this row's ("tied") when it is outside the row and outside any
 * article, and the smallest element around both it and the row holds exactly
 * one textbox (it) and no article but the row and replies to this comment
 * (each of their own comment links names this comment as comment_id and one
 * reply_comment_id). Every textbox on the page is judged; `tied` is how many
 * are this row's. The post's own "write a comment" box is not, as long as any
 * other comment shares the page with this one; on a post with this comment
 * alone it is, and nothing is pressed ("composer-open").
 *
 * For the one tied box only: whether it has the keyboard, whether it sits in
 * a dialog the row is not in, what it holds as a person would read it, and its
 * Send control: of the buttons in that smallest element called Send or Post
 * comment in any case, exactly one, called exactly that, enabled, in view and
 * hit by a press at its middle. `stray`: the keyboard is in a textbox that is
 * not the tied one. `author` is the contract's answer, unread here.
 */
const composerBody = (authorFn: string): string => `
      const EDITOR = '[contenteditable="true"][role="textbox"]';
      const LABELS = ${JSON.stringify(SUBMIT_LABELS)};
      const replyHere = (a) => {
        let any = false;
        for (const l of a.querySelectorAll("a[href]")) {
          if (l.closest(WHOLE) !== a) continue;
          let u;
          try { u = new URL(String(l.getAttribute("href") || ""), at); } catch (e) { return false; }
          if (u.origin !== ORIGIN) continue;
          const ids = u.searchParams.getAll("comment_id");
          const rs = u.searchParams.getAll("reply_comment_id");
          if (!ids.length && !rs.length) continue;
          if (rs.length !== 1 || ids.length !== 1 || ids[0] !== ID) return false;
          any = true;
        }
        return any;
      };
      const tie = (ed) => {
        if (row.contains(ed) || ed.contains(row)) return null;
        let box = ed.parentElement;
        while (box && !box.contains(row)) box = box.parentElement;
        if (!box) return null;
        const holder = ed.closest(WHOLE);
        if (holder && box.contains(holder)) return null;
        if (box.querySelectorAll(EDITOR).length !== 1) return null;
        for (const a of box.querySelectorAll(WHOLE)) if (a !== row && !replyHere(a)) return null;
        return box;
      };
      const tied = [];
      for (const ed of document.querySelectorAll(EDITOR)) {
        const box = tie(ed);
        if (box) tied.push({ ed, box });
      }
      const act = document.activeElement;
      const fe = act && typeof act.closest === "function" ? act.closest(EDITOR) : null;
      const author = (${authorFn})(row, ID);
      if (tied.length !== 1) return { tied: tied.length, focused: false, stray: fe !== null, foreign: false, text: "", author, submit: "submit-unclear" };
      const { ed, box } = tied[0];
      const like = [];
      for (const b of box.querySelectorAll('button, [role="button"]')) {
        const label = b.getAttribute("aria-label");
        const called = label === null ? String(b.textContent || "").trim() : String(label).trim();
        if (LABELS.some((w) => w.toLowerCase() === called.toLowerCase())) like.push({ b, exact: LABELS.includes(called) });
      }
      const submit = like.length === 1 && like[0].exact ? point(like[0].b, "submit") : "submit-unclear";
      return {
        tied: 1,
        focused: fe === ed,
        stray: fe !== null && fe !== ed,
        foreign: ed.closest('[role="dialog"]') !== row.closest('[role="dialog"]'),
        text: String(typeof ed.innerText === "string" ? ed.innerText : ed.textContent || ""),
        author,
        submit,
      };`;

const locateScript = (id: string): string => inPage("locate", id, LOCATE);
const composerScript = (id: string, authorFn: string): string => inPage("composer", id, composerBody(authorFn));
const repliesScript = (id: string, fn: string): string => inPage("replies", id, `\n      return (${fn})(row, ID);`);

/** The composer reading's script, exactly as sent: for the test that runs it against a stand-in page. */
export const exactComposerScript = composerScript;

// ——— reading what the page answered ———

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};
const words = (v: unknown): v is string => typeof v === "string" && v.length <= WORDS_MAX;

type Read = { ok: true; href: string; got: unknown } | { ok: false; reason: ExactReason };

function readPage(raw: string): Read {
  const unreadable = { ok: false, reason: "unreadable" } as const;
  if (raw.length > ANSWER_MAX) return unreadable;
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
    const why = PAGE_REASONS.find((r) => r === said);
    return keysAre(v, ["v", "ok", "reason"]) && why ? { ok: false, reason: why } : unreadable;
  }
  if (v.ok !== true || !keysAre(v, ["v", "ok", "href", "got"]) || typeof v.href !== "string") return unreadable;
  return { ok: true, href: v.href, got: v.got };
}

type Spot = { x: number; y: number };
function readSpot(v: unknown): Spot | null {
  if (!plain(v) || !keysAre(v, ["x", "y"])) return null;
  const at = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 10_000;
  return at(v.x) && at(v.y) ? { x: v.x, y: v.y } : null;
}

/** A person's name as a page shows it: one line, no edge spaces, no control characters. */
function nameOf(v: unknown): string | null {
  if (typeof v !== "string" || !v || v.length > NAME_MAX || v !== v.trim()) return null;
  for (const ch of v) {
    const n = ch.codePointAt(0)!;
    if (n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029) return null;
  }
  return v;
}

interface Composer {
  tied: number;
  focused: boolean;
  stray: boolean;
  foreign: boolean;
  text: string;
  author: string | null;
  submit: Spot | SubmitReason;
}
function readComposer(v: unknown): Composer | null {
  if (!plain(v) || !keysAre(v, ["tied", "focused", "stray", "foreign", "text", "author", "submit"])) return null;
  const { tied, focused, stray, foreign, text, author, submit } = v;
  if (typeof tied !== "number" || !Number.isSafeInteger(tied) || tied < 0 || tied > 100) return null;
  if (typeof focused !== "boolean" || typeof stray !== "boolean" || typeof foreign !== "boolean" || !words(text)) return null;
  if (author !== null && (typeof author !== "string" || author.length > NAME_MAX)) return null;
  const why = SUBMIT_REASONS.find((r) => r === submit);
  const spot = why ? null : readSpot(submit);
  if (!why && !spot) return null;
  return { tied, focused, stray, foreign, text, author, submit: why ?? spot! };
}

/** What a box holds, as read: a box's last line break is how an empty paragraph reads, not words. */
const held = (text: string): string => text.replace(/\n+$/, "");

/**
 * What the box may hold before anything is typed: nothing, or exactly the
 * comment author's verified name and one space (as the page puts a mention).
 * Anything else, the name alone or with more after it included, is null.
 */
export function prefixOf(text: string, author: string): string | null {
  const t = held(text);
  if (t === "") return "";
  return t === `${author} ` || t === `${author} ` ? t : null;
}

/** The same words, a no-break space read as a space. */
const sameWords = (a: string, b: string): boolean => a.replaceAll(" ", " ") === b.replaceAll(" ", " ");

interface Seen {
  id: string;
  parent: string;
  author: string;
  text: string;
  own: boolean;
}
type Replies = { complete: boolean; items: Seen[]; conflict: boolean };

/**
 * Every reply as read, strictly; or null. One reply number shown more than
 * once is taken once when every copy is alike (same comment, author, words,
 * ownership); copies that differ in anything are a `conflict`, and nothing
 * read from them is trusted. Every reply must be under `parent`.
 */
export function readReplies(v: unknown, parent: string): Replies | null {
  if (!plain(v) || !keysAre(v, ["complete", "items"]) || typeof v.complete !== "boolean" || !Array.isArray(v.items) || v.items.length > CANDIDATES_MAX) return null;
  const byId = new Map<string, Seen>();
  let conflict = false;
  for (const r of v.items) {
    if (!plain(r) || !keysAre(r, ["id", "parent", "author", "text", "own"])) return null;
    if (!isCommentId(r.id) || r.id === parent || !isCommentId(r.parent) || typeof r.author !== "string" || !r.author || r.author.length > NAME_MAX || !words(r.text) || typeof r.own !== "boolean") return null;
    const one: Seen = { id: r.id, parent: r.parent, author: r.author, text: r.text, own: r.own };
    const was = byId.get(one.id);
    if (was) {
      if (was.parent !== one.parent || was.author !== one.author || was.text !== one.text || was.own !== one.own) conflict = true;
      continue;
    }
    byId.set(one.id, one);
  }
  const items = [...byId.values()];
  if (!conflict && items.some((x) => x.parent !== parent)) return null;
  return { complete: v.complete, items, conflict };
}

// ——— the one send ———

async function sendExact(browser: BrowserDeps, c: ExactContracts, target: { postId: string; commentId: string }, draft: string, ready: Ready): Promise<ExactResult> {
  const input = { presses: 0, typed: 0, submits: 0, reloads: 0 };
  const end = (outcome: ExactResult["outcome"], step: ExactStep, reason: ExactReason, replyId: string | null = null): ExactResult => ({ outcome, step, reason, input: { ...input }, replyId });
  const refuse = (step: ExactStep, reason: ExactReason): ExactResult => end("refused", step, reason);

  // request
  const post = target.postId;
  const id = target.commentId;
  if (!isPostKey(post)) return refuse("request", "bad-post-id");
  if (!isCommentId(id) || id === post) return refuse("request", "bad-comment-id");
  const text = readDraft(draft);
  if (text === null || text.includes("\n")) return refuse("request", "bad-draft");

  // tab
  const opened = await browserExact(browser, FB_ORIGIN);
  if ("refused" in opened) return refuse("tab", opened.refused);
  const tab = opened.tab;
  try {
    return await shoot(browser, c, tab, post, id, text, ready, input, end);
  } finally {
    tab.close();
  }
}

/** Where the tab is: one exact thread, of this post, naming no other comment; its thread, or why not. */
function where(href: string, post: string, id: string): { thread: string } | { off: ExactReason } {
  const l = linkOf(href);
  if (l.kind === "comment" && l.id !== id) return { off: "wrong-comment" };
  if (l.kind === "reply" || l.kind === "malformed") return { off: "wrong-comment" };
  if (l.kind === "challenge") return { off: "auth-or-checkpoint" };
  if (l.kind !== "comment" && l.kind !== "unrelated") return { off: "off-origin" };
  if (l.thread === null) return { off: "unsupported-thread" };
  return postKeyOfThread(l.thread) === post ? { thread: l.thread } : { off: "wrong-thread" };
}

async function shoot(
  browser: BrowserDeps,
  c: ExactContracts,
  tab: ExactTab,
  post: string,
  id: string,
  text: string,
  ready: Ready,
  input: ExactResult["input"],
  end: (outcome: ExactResult["outcome"], step: ExactStep, reason: ExactReason, replyId?: string | null) => ExactResult,
): Promise<ExactResult> {
  const sleep = browser.sleep;
  // The thread the first reading was on: every later one must be on it too.
  let thread: string | null = null;
  const look = async (script: string): Promise<Read> => {
    let raw: string;
    try {
      raw = await tab.evaluate(script);
    } catch {
      return { ok: false, reason: tab.broken() ? "browser-lost" : "page-would-not-run" };
    }
    const a = readPage(raw);
    if (!a.ok) return a;
    const at = where(a.href, post, id);
    if ("off" in at) return { ok: false, reason: at.off };
    thread ??= at.thread;
    return at.thread === thread ? a : { ok: false, reason: "wrong-thread" };
  };

  // tab, then row: the structured reading, unchanged; then this row, by its number.
  let routing: string;
  try {
    routing = await tab.evaluate(ROUTING_SCRIPT);
  } catch {
    return end("refused", "tab", tab.broken() ? "browser-lost" : "page-would-not-run");
  }
  const r = readRoutingAnswer(routing);
  if ("refused" in r) return end("refused", "tab", r.refused === "unreadable" ? "unreadable" : r.refused);
  if (!r.ids.includes(id)) return end("refused", "row", "not-structured");
  const found = await look(locateScript(id));
  if (!found.ok) return end("refused", "row", found.reason);
  if (!readSpot(found.got)) return end("refused", "row", "unreadable");

  // before: no box of this row's open, the author's name, every reply.
  const boxScript = composerScript(id, c.author);
  const readScript = repliesScript(id, c.replies);
  const comp0 = await look(boxScript);
  if (!comp0.ok) return end("refused", "before", comp0.reason);
  const open0 = readComposer(comp0.got);
  if (!open0) return end("refused", "before", "unreadable");
  if (open0.tied !== 0) return end("refused", "before", "composer-open");
  const author = nameOf(open0.author);
  if (author === null) return end("refused", "before", "author-unclear");
  const rep0 = await look(readScript);
  if (!rep0.ok) return end("refused", "before", rep0.reason);
  const before = readReplies(rep0.got, id);
  if (!before) return end("refused", "before", "unreadable");
  if (before.conflict) return end("refused", "before", "conflicting-copies");
  if (!before.complete) return end("refused", "before", "replies-incomplete");
  if (before.items.some((x) => x.own)) return end("refused", "before", "already-replied");

  // composer: the row and its Reply found afresh, pressed once, then waited for. From the press on, a stop before Send abandons.
  const spot = await look(locateScript(id));
  if (!spot.ok) return end("refused", "composer", spot.reason);
  const at = readSpot(spot.got);
  if (!at) return end("refused", "composer", "unreadable");
  const abandon = (step: ExactStep, reason: ExactReason): ExactResult => end("abandoned", step, reason);
  let prefix = "";
  let send: Spot | null = null;
  try {
    input.presses++;
    try {
      await tab.press(at.x, at.y);
    } catch {
      return abandon("composer", "press-failed");
    }
    let opened = false;
    let last: ExactReason = "no-composer";
    for (let waited = 0; waited < COMPOSER_WAIT_MS && !opened; waited += POLL_MS) {
      await sleep(POLL_MS);
      const now = await look(boxScript);
      if (!now.ok) return abandon("composer", now.reason);
      const k = readComposer(now.got);
      if (!k) return abandon("composer", "unreadable");
      if (k.tied === 0) {
        last = k.stray ? "composer-not-tied" : "no-composer";
        continue;
      }
      if (k.tied > 1) return abandon("composer", "many-composers");
      if (k.author !== author) return abandon("composer", "author-changed");
      if (k.foreign) return abandon("composer", "composer-in-other-window");
      if (k.stray) return abandon("composer", "composer-not-tied");
      const p = prefixOf(k.text, author);
      if (p === null) return abandon("composer", "composer-not-empty");
      if (!k.focused) {
        last = "composer-not-focused";
        continue;
      }
      prefix = p;
      opened = true;
    }
    if (!opened) return abandon("composer", last);

    // typed: once, then the same box must hold exactly the verified prefix and the draft.
    input.typed++;
    try {
      await tab.insertText(text);
    } catch {
      return abandon("typed", "type-failed");
    }
    const after = await look(boxScript);
    if (!after.ok) return abandon("typed", "typed-not-sent");
    const k = readComposer(after.got);
    if (!k || k.tied !== 1 || !k.focused || k.stray || k.foreign || k.author !== author || held(k.text) !== prefix + text) return abandon("typed", "typed-not-sent");
    if (tab.broken()) return abandon("typed", "browser-lost");
    if (typeof k.submit === "string") return abandon("submit", k.submit);
    send = k.submit;
  } catch {
    return abandon("composer", "page-error");
  }
  if (!send) return abandon("submit", "submit-unclear");

  // submit: the coordinator's last gate, asked once; on its yes, and no await between, the one press of Send.
  let go: boolean;
  try {
    go = (await ready(before.items.map((x) => x.id))) === true;
  } catch {
    go = false;
  }
  if (!go) return abandon("submit", "held-back");
  const unresolved = (step: ExactStep, reason: ExactReason): ExactResult => end("unresolved", step, reason);
  input.submits++;
  try {
    await tab.press(send.x, send.y);
  } catch {
    return unresolved("submit", "submit-unacknowledged");
  }

  // receipt: one reload, then the replies under the row read afresh, owing nothing to what was read before.
  const posted = prefix + text;
  try {
    await sleep(RECEIPT_WAIT_MS);
    input.reloads++;
    try {
      await tab.reload();
    } catch {
      return unresolved("receipt", "reload-failed");
    }
    let got: Read = { ok: false, reason: "page-loading" };
    const settling = new Set<ExactReason>(["page-loading", "no-row", "page-would-not-run", "navigated"]);
    for (let waited = 0; waited < RELOAD_WAIT_MS; waited += POLL_MS) {
      await sleep(POLL_MS);
      got = await look(readScript);
      if (got.ok || !settling.has(got.reason)) break;
    }
    if (!got.ok) return unresolved("receipt", got.reason);
    const now = readReplies(got.got, id);
    if (!now) return unresolved("receipt", "unreadable");
    if (now.conflict) return unresolved("receipt", "conflicting-copies");
    if (!now.complete) return unresolved("receipt", "replies-incomplete");
    const was = new Set(before.items.map((x) => x.id));
    const fresh = now.items.filter((x) => !was.has(x.id));
    if (fresh.length === 0) return unresolved("receipt", "no-new-reply");
    if (fresh.length > 1) return unresolved("receipt", "many-new-replies");
    const mine = fresh[0]!;
    if (!mine.own) return unresolved("receipt", "not-own-reply");
    if (!sameWords(held(mine.text), posted)) return unresolved("receipt", "words-differ");
    if (!before.items.every((b) => now.items.some((x) => x.id === b.id))) return unresolved("receipt", "replies-gone");
    return end("verified", "receipt", "verified", mine.id);
  } catch {
    return unresolved("receipt", "page-error");
  }
}
