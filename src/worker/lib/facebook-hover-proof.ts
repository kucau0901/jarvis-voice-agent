/**
 * A read-only proof that one Facebook comment's canonical timestamp link,
 * hovered once, shows exactly one tooltip that belongs to it. Evidence only:
 * it is wired to no route, tool, routine, job or alarm, reads and writes no
 * storage, and gives back no words of the page. Nothing reads its answer to
 * decide a send: COMMENT_TIME_ZONE and every source contract stay null.
 *
 * The one input it may send is one pointer move, with no button held
 * (browserHoverTab: Input.dispatchMouseEvent of type mouseMoved). There is no
 * press, click, key, typing, scroll, reload or navigation here; that tab
 * offers none.
 *
 * The steps, each passing or stopping, in fixed words of this file's only:
 *   request  a post key (its number, or its opaque pfbid key, handled.ts
 *            isPostKey) and a comment number, different.
 *   tab      the tab already in front, on FB_ORIGIN, at the debugging port
 *            asked; ROUTING_SCRIPT reads it, unchanged.
 *   row      the comment is one of that reading's structured rows.
 *   before   one reading: the tab on one exact thread of exactly this post,
 *            at exactly the address listed; the comment's row found by its own
 *            number; in it exactly one canonical link (comment_id = this
 *            comment, no reply_comment_id), shown, in view without scrolling,
 *            and what the pointer at its middle lands on; and no visible
 *            role="tooltip" anywhere on the page.
 *   hover    the pointer moved once to that link's middle. Never repeated.
 *   after    readings every POLL_MS up to HOVER_WAIT_MS, each the whole check
 *            again (same address, same row, same one link, its middle within
 *            one pixel of the place hovered, the link :hover), and then: no
 *            tooltip yet (waited for), more than one (refused), or exactly one,
 *            which must sit within TOOLTIP_GAP_PX of the link, be named by the
 *            link's aria-describedby when the link or its row's chain names
 *            any, and hold one short line of words.
 *   receipt  the tab in front is still the same tab at the same address.
 *
 * What has not been checked against a cleaned fixture of the real page, and
 * so is only evidence-gathering, never a contract: that the real tooltip is
 * role="tooltip", that it appears within HOVER_WAIT_MS, and that it sits
 * within TOOLTIP_GAP_PX of the link.
 */
import { isCommentId, isPostKey } from "./handled.ts";
import { browserHoverTab, type BrowserDeps, type HoverTab } from "./browser.ts";
import { AUTH_PATHS, FB_ORIGIN, ROUTING_SCRIPT, readRoutingAnswer } from "./facebook-targets.ts";
import { linkOf, postKeyOfThread } from "./facebook-notification-proof.ts";

/** How often the page is read while waiting for the tooltip. */
export const POLL_MS = 250;
/** How long the tooltip has to show after the one hover. Not yet checked against the real page. */
export const HOVER_WAIT_MS = 2_000;
/** The farthest a tooltip may sit from the link it is taken to belong to, in CSS pixels. Not yet checked against the real page. */
export const TOOLTIP_GAP_PX = 48;
/** The longest tooltip words read. */
export const TOOLTIP_MAX = 64;
/** The longest answer read from a page. */
const ANSWER_MAX = 100_000;

export const HOVER_STEPS = ["request", "tab", "row", "before", "hover", "after", "receipt"] as const;
export type HoverStep = (typeof HOVER_STEPS)[number];

/** What the in-page checks may answer. Anything else from a page is "unreadable". */
export const PROOF_PAGE_REASONS = [
  "not-top-frame",
  "off-origin",
  "auth-or-checkpoint",
  "page-loading",
  "navigated",
  "page-error",
  "no-row",
  "many-rows",
  "link-unclear",
  "link-unusable",
  "link-offscreen",
  "link-covered",
] as const;
const HOVER_PAGE_REASONS = [...PROOF_PAGE_REASONS, "tooltip-before", "link-moved", "not-hovered"] as const;
type PageReason = (typeof HOVER_PAGE_REASONS)[number];

export const HOVER_REASONS = [
  // request
  "bad-post-id",
  "bad-comment-id",
  // tab
  "browser-unreachable",
  "no-tab",
  "no-answer",
  "browser-lost",
  "page-would-not-run",
  "unreadable",
  "too-many-candidates",
  "too-many-links",
  // any reading
  ...HOVER_PAGE_REASONS,
  "not-structured",
  "unsupported-thread",
  "wrong-thread",
  "wrong-comment",
  "address-changed",
  // hover
  "hover-failed",
  // after
  "no-tooltip",
  "many-tooltips",
  "tooltip-far",
  "tooltip-not-described",
  "tooltip-unreadable",
  // receipt
  "tab-changed",
  "bound",
] as const;
export type HoverReason = (typeof HOVER_REASONS)[number];

export interface HoverProof {
  /** refused: no tooltip was proved to belong to the link. proved: exactly one did. */
  outcome: "refused" | "proved";
  step: HoverStep;
  reason: HoverReason;
  /** Pointer moves sent: 0 or 1. Nothing else is ever sent. */
  hovers: 0 | 1;
}

// ——— in the page ———

/**
 * One synchronous script: where the page is, checked first from `location`;
 * then the comment's row, found by its own number (a labelled article whose
 * own link names exactly this comment, and no reply), and `links`, that row's
 * own canonical links to it; then `body`; then the address checked again. Its
 * answer is JSON: a reason, or the address and what `body` gave. Written
 * without a backslash. `mark` only tells the readings apart in a test.
 * Shared with lib/facebook-owner-proof.ts.
 */
export function proofFrame(mark: string, id: string, body: string, consts = ""): string {
  return `(() => { /*proof:${mark}*/
  const ORIGIN = ${JSON.stringify(FB_ORIGIN)};
  const ID = ${JSON.stringify(id)};${consts}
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
    const canon = (a) => {
      let u;
      try { u = new URL(String(a.getAttribute("href") || ""), at); } catch (e) { return false; }
      if (u.origin !== ORIGIN || u.searchParams.has("reply_comment_id")) return false;
      const ids = u.searchParams.getAll("comment_id");
      return ids.length === 1 && ids[0] === ID;
    };
    const rows = [];
    for (const r of document.querySelectorAll('[role="article"][aria-label]')) {
      if (!String(r.getAttribute("aria-label") || "").trim()) continue;
      for (const a of r.querySelectorAll("a[href]")) if (a.closest(WHOLE) === r && canon(a)) { rows.push(r); break; }
    }
    if (!rows.length) return stop("no-row");
    if (rows.length > 1) return stop("many-rows");
    const row = rows[0];
    const links = [];
    for (const a of row.querySelectorAll("a[href]")) if (a.closest(WHOLE) === row && canon(a)) links.push(a);
    const shown = (e) => {
      if (e.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return s.display !== "none" && s.visibility === "visible" && Number(s.opacity) !== 0 && r.width >= 1 && r.height >= 1;
    };
    const point = (b) => {
      if (b.closest('[disabled], [aria-disabled="true"], [inert], [hidden], [aria-hidden="true"]')) return "link-unusable";
      const s = getComputedStyle(b);
      const r = b.getBoundingClientRect();
      if (s.pointerEvents === "none" || s.display === "none" || s.visibility !== "visible" || Number(s.opacity) === 0 || !(r.width >= 2 && r.height >= 2)) return "link-unusable";
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (!(x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)) return "link-offscreen";
      const hit = document.elementFromPoint(x, y);
      if (!hit || (hit !== b && !b.contains(hit))) return "link-covered";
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

const TIPS = `
      const tips = [];
      for (const t of document.querySelectorAll('[role="tooltip"]')) if (shown(t)) tips.push(t);`;

/** Before the hover: the one canonical link's middle, and no tooltip showing anywhere. */
const BEFORE = `
      if (links.length !== 1) return "link-unclear";
      const p = point(links[0]);
      if (typeof p === "string") return p;${TIPS}
      if (tips.length) return "tooltip-before";
      return p;`;

/**
 * After the hover: the same one link, still where it was hovered, under the
 * pointer; then the visible tooltips. For exactly one: its gap to the link,
 * whether aria-describedby on the link (or up its row) names it, and its
 * words, which are judged in this file and never given back.
 */
const AFTER = `
      if (links.length !== 1) return "link-unclear";
      const link = links[0];
      const p = point(link);
      if (typeof p === "string") return p;
      if (Math.abs(p.x - X) > 1 || Math.abs(p.y - Y) > 1) return "link-moved";
      let hovered = false;
      try { hovered = link.matches(":hover") === true; } catch (e) { hovered = false; }
      if (!hovered) return "not-hovered";${TIPS}
      if (tips.length !== 1) return { tooltips: tips.length, gap: null, described: null, text: null };
      const t = tips[0];
      const a = link.getBoundingClientRect();
      const b = t.getBoundingClientRect();
      const gap = Math.max(0, b.left - (a.left + a.width), a.left - (b.left + b.width), b.top - (a.top + a.height), a.top - (b.top + b.height));
      const named = [];
      for (let e = link; e; e = e.parentElement) {
        const d = e.getAttribute("aria-describedby");
        if (d !== null) for (const w of String(d).split(" ")) if (w) named.push(w);
        if (e === row) break;
      }
      const tid = t.getAttribute("id");
      const described = named.length === 0 ? "none" : tid && named.includes(tid) ? "names-it" : "names-other";
      const text = String(typeof t.innerText === "string" ? t.innerText : t.textContent || "");
      return { tooltips: 1, gap, described, text };`;

export const hoverBeforeScript = (id: string): string => proofFrame("before", id, BEFORE);
export const hoverAfterScript = (id: string, x: number, y: number): string => proofFrame("after", id, AFTER, `\n  const X = ${JSON.stringify(x)};\n  const Y = ${JSON.stringify(y)};`);

// ——— reading what the page answered ———

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};

export type PageRead<R extends string> = { ok: true; href: string; got: unknown } | { ok: false; reason: R | "unreadable" };

/** One page answer, strictly: a reason from `reasons`, or the address and what the body gave. Shared with the owner proof. */
export function readProofAnswer<R extends string>(raw: unknown, reasons: readonly R[]): PageRead<R> {
  const unreadable = { ok: false, reason: "unreadable" } as const;
  if (typeof raw !== "string" || raw.length > ANSWER_MAX) return unreadable;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return unreadable;
  }
  if (!plain(v) || v.v !== 1) return unreadable;
  if (v.ok === false) {
    const said = v.reason;
    const why = reasons.find((r) => r === said);
    return keysAre(v, ["v", "ok", "reason"]) && why ? { ok: false, reason: why } : unreadable;
  }
  if (v.ok !== true || !keysAre(v, ["v", "ok", "href", "got"]) || typeof v.href !== "string") return unreadable;
  return { ok: true, href: v.href, got: v.got };
}

/**
 * Where a reading was taken, as evidence: exactly the address the tab was
 * listed at, on one exact thread of exactly this post, naming no other
 * comment and no reply. Shared with the owner proof.
 */
export function onThread(href: string, listed: string, post: string, id: string): null | "address-changed" | "wrong-comment" | "auth-or-checkpoint" | "off-origin" | "unsupported-thread" | "wrong-thread" {
  if (href !== listed) return "address-changed";
  const l = linkOf(href);
  if (l.kind === "comment" && l.id !== id) return "wrong-comment";
  if (l.kind === "reply" || l.kind === "malformed") return "wrong-comment";
  if (l.kind === "challenge") return "auth-or-checkpoint";
  if (l.kind !== "comment" && l.kind !== "unrelated") return "off-origin";
  if (l.thread === null) return "unsupported-thread";
  // The post's key as the replies path keys it: its number, or its opaque pfbid key (handled.ts isPostKey).
  return postKeyOfThread(l.thread) === post ? null : "wrong-thread";
}

type Spot = { x: number; y: number };
function readSpot(v: unknown): Spot | null {
  if (!plain(v) || !keysAre(v, ["x", "y"])) return null;
  const at = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 10_000;
  return at(v.x) && at(v.y) ? { x: v.x, y: v.y } : null;
}

type After = { tooltips: number; gap: number | null; described: "none" | "names-it" | "names-other" | null; text: string | null };
function readAfter(v: unknown): After | null {
  if (!plain(v) || !keysAre(v, ["tooltips", "gap", "described", "text"])) return null;
  const { tooltips, gap, described, text } = v;
  if (typeof tooltips !== "number" || !Number.isSafeInteger(tooltips) || tooltips < 0 || tooltips > 10_000) return null;
  if (tooltips !== 1) return gap === null && described === null && text === null ? { tooltips, gap: null, described: null, text: null } : null;
  if (typeof gap !== "number" || !Number.isFinite(gap) || gap < 0) return null;
  if (described !== "none" && described !== "names-it" && described !== "names-other") return null;
  if (typeof text !== "string" || text.length > ANSWER_MAX) return null;
  return { tooltips, gap, described, text };
}

/** One short line: not empty, no edge spaces, no control or line-separator characters, at most TOOLTIP_MAX long. */
export function oneLine(v: unknown, max: number): v is string {
  if (typeof v !== "string" || !v || v.length > max || v !== v.trim()) return false;
  for (const ch of v) {
    const n = ch.codePointAt(0)!;
    if (n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029) return false;
  }
  return true;
}

// ——— the proof ———

export async function hoverProof(deps: BrowserDeps, target: { postId: string; commentId: string }): Promise<HoverProof> {
  let hovers: 0 | 1 = 0;
  const end = (outcome: HoverProof["outcome"], step: HoverStep, reason: HoverReason): HoverProof => ({ outcome, step, reason, hovers });
  const refuse = (step: HoverStep, reason: HoverReason): HoverProof => end("refused", step, reason);

  // request
  const post = target?.postId;
  const id = target?.commentId;
  if (!isPostKey(post)) return refuse("request", "bad-post-id");
  if (!isCommentId(id) || id === post) return refuse("request", "bad-comment-id");

  // tab
  const opened = await browserHoverTab(deps, FB_ORIGIN);
  if ("refused" in opened) return refuse("tab", opened.refused);
  const tab: HoverTab = opened.tab;
  try {
    const look = async (script: string): Promise<PageRead<PageReason | HoverReason>> => {
      let raw: string;
      try {
        raw = await tab.evaluate(script);
      } catch {
        return { ok: false, reason: tab.broken() ? "browser-lost" : "page-would-not-run" };
      }
      const a = readProofAnswer(raw, HOVER_PAGE_REASONS);
      if (!a.ok) return a;
      const off = onThread(a.href, tab.front.url, post, id);
      return off ? { ok: false, reason: off } : a;
    };

    let routing: string;
    try {
      routing = await tab.evaluate(ROUTING_SCRIPT);
    } catch {
      return refuse("tab", tab.broken() ? "browser-lost" : "page-would-not-run");
    }
    const r = readRoutingAnswer(routing);
    if ("refused" in r) return refuse("tab", r.refused);

    // row
    if (!r.ids.includes(id)) return refuse("row", "not-structured");

    // before
    const b = await look(hoverBeforeScript(id));
    if (!b.ok) return refuse("before", b.reason);
    const at = readSpot(b.got);
    if (!at) return refuse("before", "unreadable");

    // hover: once, never repeated. From here a lost answer still counts as sent.
    hovers = 1;
    try {
      await tab.hover(at.x, at.y);
    } catch {
      return refuse("hover", "hover-failed");
    }

    // after
    const afterScript = hoverAfterScript(id, at.x, at.y);
    let bound = false;
    for (let waited = 0; waited < HOVER_WAIT_MS && !bound; waited += POLL_MS) {
      await deps.sleep(POLL_MS);
      const a = await look(afterScript);
      if (!a.ok) return refuse("after", a.reason);
      const k = readAfter(a.got);
      if (!k) return refuse("after", "unreadable");
      if (k.tooltips === 0) continue;
      if (k.tooltips > 1) return refuse("after", "many-tooltips");
      if (k.gap! > TOOLTIP_GAP_PX) return refuse("after", "tooltip-far");
      if (k.described === "names-other") return refuse("after", "tooltip-not-described");
      if (!oneLine(k.text, TOOLTIP_MAX)) return refuse("after", "tooltip-unreadable");
      bound = true;
    }
    if (!bound) return refuse("after", "no-tooltip");

    // receipt
    if (tab.broken()) return refuse("receipt", "browser-lost");
    if (!(await tab.same())) return refuse("receipt", "tab-changed");
    return end("proved", "receipt", "bound");
  } finally {
    tab.close();
  }
}
