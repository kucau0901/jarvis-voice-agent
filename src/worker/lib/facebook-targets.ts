/**
 * A diagnostic of comment-row structure on the Facebook page already open in
 * the browser Jarvis drives: how many rows on it have the shape a reply would
 * need to be aimed at one comment, and why the others do not.
 *
 * It reads, once, and changes nothing (lib/browser.ts browserPeek): no tab is
 * opened, nothing is navigated, pressed, typed or posted, nobody is signed in,
 * no model is asked and nothing is stored. routes/facebook-targets.ts and
 * routes/facebook-routing.ts (facebookRouting, below) are the only ways in, on
 * the owner's own request; there is no tool for either.
 *
 * What comes back is counts and reasons, in this file's words only. A link, a
 * comment's number, its words, its author and the page's address never leave
 * the page (ROUTING_SCRIPT alone also gives the structured rows' numbers, to
 * facebookRouting(), which drops them after counting): the script gives back
 * numbers under fixed names, and readAnswer()
 * drops anything that is not exactly that, so a page that answers something
 * else of its own is "unreadable" and none of its words are passed on.
 *
 * What a "structured" row is, and all it is:
 *   - an element with role="article" and a non-empty aria-label, with no such
 *     element inside it or around it, of at most ROW_NODES elements;
 *   - holding exactly one link that names a comment, on this exact origin,
 *     with one numeric comment_id and no reply_comment_id. Set aside first,
 *     and only on a page that is one exact thread (threadOf's shapes): a
 *     row's own link to a profile, as seen live on an author's name, that
 *     names no comment number at all. That is: this exact origin, no name,
 *     password or fragment; a path of one segment that could be a page's or
 *     person's own address (handled.ts isOwnerSegment's rule: not a .php,
 *     not a reserved first segment); no query key but comment_id, once,
 *     __tn__, at most once, and __cft__[0] (that exact key, as decoded; no
 *     other index), at most once; and that comment_id opaque, which is all that is
 *     looked at in it: holding a letter, no control character, and not a
 *     comment number in any spelling (so it is never counted as one, here or
 *     in the duplicate check). It is never decoded or matched against the
 *     row's number. Any other such link still counts, and is refused as it
 *     always was;
 *   - holding exactly one thing called "Reply" (by its words or its
 *     aria-label, in any case, among its buttons and links), which is a
 *     button, called exactly "Reply", and not plainly disabled or hidden;
 *   - that link and that button being the row's own: the nearest article
 *     around each, labelled or not, is the row;
 *   - whose comment number no other candidate row names. Every candidate row
 *     counts for that, the ones turned away too (a nested row, an unlabelled
 *     one, a reply's, one with two numbers): any link in one, on this origin,
 *     that carries the number as comment_id or reply_comment_id. So a comment
 *     whose replies are open on the page, each naming it as their parent, is
 *     not structured either.
 *
 * What it is not. Nothing here knows that the link is the comment's timestamp
 * (it is only the one link in the row that names a comment), when the comment
 * was made, whose post it is under, or that the row is a comment at all rather
 * than something marked up alike. A button called "Reply" in the markup is not
 * one a person can see or use: only what the markup and the style of the
 * button itself plainly say is checked, never what is drawn over it, scrolled
 * away, or refused when pressed. No trusted contract for any of those exists
 * in the page's markup, so `timestamps` and `ownPost` are always "unverified"
 * and `eligibleForPosting` is always 0. A structured row is not a target.
 */
import { browserPeek, type BrowserDeps, type PeekRefusal } from "./browser.ts";
import { isCommentId, NOT_OWNERS } from "./handled.ts";

/** The one origin read. Not facebook.com, not m. or web. or a look-alike: this, exactly. */
export const FB_ORIGIN = "https://www.facebook.com";
/** More candidate rows than this and none is judged: a row's number could repeat past what was looked at. */
export const MAX_ROWS = 200;
/** A row with more elements than this is not one comment's row (a whole post marked up as an article). */
export const ROW_NODES = 400;
/** More links inside candidate rows than this and none is judged: whether a row's number is named elsewhere could not be settled. */
export const MAX_LINKS = 4000;
/**
 * Query names that pick a thread: the one list the notification proof's
 * threadOf() reads (it imports this; nothing here imports it), and the one the in-page script reads to know the page is
 * on one exact thread before a profile link is set aside (below). A test
 * holds the two readings of a page's address the same.
 */
export const THREAD_PARAMS = ["story_fbid", "id", "fbid", "v", "set", "post_id", "story_id", "multi_permalinks", "permalink_id", "ft_ent_identifier", "album_id", "photo_id", "video_id", "pfbid", "owner_id", "group_id", "substory_index"] as const;
/** The longest opaque comment_id a profile link may carry and still be set aside. */
const OPAQUE_MAX = 512;
/** The longest answer a page's script can honestly give: every reason once, with its count. */
const ANSWER_MAX = 2048;

/** What every answer says, read or not: nothing here is known to be a timestamp, the owner's post, or fit to reply to. */
export const UNVERIFIED = { timestamps: "unverified", ownPost: "unverified", eligibleForPosting: 0 } as const;

/** Why a candidate row is not a structured one. One reason a row, the first that applies. */
export const ROW_REASONS = [
  "nested",
  "contains-nested",
  "oversized",
  "malformed-link",
  "unowned-comment-link",
  "off-origin-link",
  "reply-row",
  "malformed-comment-id",
  "ambiguous-comment-id",
  "no-comment-link",
  "multiple-comment-links",
  "no-reply-control",
  "multiple-reply-controls",
  "unclear-reply-control",
  "unowned-reply-control",
  "disabled-reply-control",
  "hidden-reply-control",
  "duplicate-comment-id",
] as const;
export type RowReason = (typeof ROW_REASONS)[number];

/**
 * Why no row was judged at all, on the browser's side: what browserPeek says,
 * before a page is asked or when one gives nothing. Only code here says these.
 */
export const BROWSER_REASONS = ["browser-unreachable", "no-tab", "off-origin", "no-answer"] as const satisfies readonly PeekRefusal[];

/**
 * The same, on the page's side: all that TARGETS_SCRIPT may answer, and so all
 * that is taken from a page. A list of its own: a page that answers one of
 * the browser's reasons (a browser that did not answer, say) is "unreadable".
 * "off-origin" is in both, each side looking for itself where the tab is.
 */
export const IN_PAGE_REASONS = ["not-top-frame", "off-origin", "auth-or-checkpoint", "page-loading", "too-many-candidates", "too-many-links", "navigated", "page-error"] as const;
export type InPageReason = (typeof IN_PAGE_REASONS)[number];
/** What is said of a page whose answer was taken: one of its reasons, or that the answer was not one this file reads. */
export type PageSaid = InPageReason | "unreadable";

/** Where Facebook asks who you are, or stops you to check: nothing is read there. */
export const AUTH_PATHS = ["/login", "/checkpoint", "/recover", "/two_step_verification", "/two_factor", "/reg", "/r.php", "/privacy/consent"];

/**
 * Run in the page, once, in one synchronous turn. Where the page is comes
 * first, in the same evaluation as the reading: the frame, the exact origin
 * (of a document loaded over https: a blob: address made there has the
 * origin and is refused) and whether the address is one that asks who you are are settled from
 * `location` alone, before the document is touched, so a page that moved after
 * it was listed is refused before any of it is read; and the address is looked
 * at again at the end. It only reads: no press, focus, scroll, event, request,
 * attribute or storage write. Its answer is JSON of numbers under the names
 * above.
 *
 * A comment's number is counted before any row is judged: every link inside a
 * candidate row is looked at once, given to the nearest candidate row around
 * it (so a row inside another is not counted twice for one link), and each
 * number it names on this origin is noted against that row. A judged row is
 * structured only when its number was noted against itself alone.
 *
 * Written without a backslash, so it is the same text here as in the page.
 *
 * `withIds` adds only this: the numbers of the structured rows, under `ids`,
 * for ROUTING_SCRIPT. Without it the text is exactly what it was, so
 * TARGETS_SCRIPT and what /api/facebook/targets gives back are unchanged.
 */
function targetsScript(withIds: boolean): string {
  return `(() => {
  const ORIGIN = ${JSON.stringify(FB_ORIGIN)};
  const stop = (reason) => JSON.stringify({ v: 1, ok: false, reason });
  try {
    if (window.top !== window) return stop("not-top-frame");
    const at = String(location.href);
    const here = new URL(at);
    if (location.protocol !== "https:" || here.protocol !== "https:" || location.origin !== ORIGIN || here.origin !== ORIGIN) return stop("off-origin");
    const path = String(location.pathname).toLowerCase();
    if (${JSON.stringify(AUTH_PATHS)}.some((p) => path === p || path.startsWith(p + "/") || path.startsWith(p + "."))) return stop("auth-or-checkpoint");
    if (document.readyState !== "complete") return stop("page-loading");
    if (document.querySelectorAll('input[type="password"], form[action*="/login"], form[action*="/checkpoint"]').length) return stop("auth-or-checkpoint");
    const ROW = '[role="article"][aria-label]';
    const WHOLE = 'article, [role="article"]';
    const all = document.querySelectorAll(ROW);
    if (all.length > ${MAX_ROWS}) return stop("too-many-candidates");
    const linked = document.querySelectorAll(ROW + " a[href]");
    if (linked.length > ${MAX_LINKS}) return stop("too-many-links");
    const ID = /^[1-9][0-9]{4,24}$/;
    const LOOSE = /^0*([1-9][0-9]{4,24})$/;
    const PFBID = /^pfbid0[0-9A-Za-z]{20,110}$/;
    const POSTS = new RegExp("^/([A-Za-z0-9.]{1,80})/posts/([0-9A-Za-z]{1,120})/?$");
    const THREAD_PARAMS = ${JSON.stringify(THREAD_PARAMS)};
    const NOT_OWNERS = ${JSON.stringify([...NOT_OWNERS])};
    const post = (s) => typeof s === "string" && (ID.test(s) || PFBID.test(s));
    const thread = (() => {
      if (here.hash) return false;
      const sel = [...here.searchParams.keys()].filter((k) => THREAD_PARAMS.includes(k.toLowerCase()));
      if (here.pathname === "/permalink.php" || here.pathname === "/story.php") {
        const s = here.searchParams.getAll("story_fbid");
        const o = here.searchParams.getAll("id");
        return sel.length === 2 && s.length === 1 && o.length === 1 && post(s[0]) && ID.test(o[0]);
      }
      const m = POSTS.exec(here.pathname);
      return !!m && post(m[2]) && !sel.length;
    })();
    const named = new Map();
    for (const a of linked) {
      let u;
      try { u = new URL(String(a.getAttribute("href") || ""), at); } catch (e) { continue; }
      if (u.origin !== ORIGIN) continue;
      const row = a.closest(ROW);
      for (const v of [...u.searchParams.getAll("comment_id"), ...u.searchParams.getAll("reply_comment_id")]) {
        const m = LOOSE.exec(String(v).trim());
        if (!m) continue;
        if (!named.has(m[1])) named.set(m[1], new Set());
        named.get(m[1]).add(row);
      }
    }
    const control = (s) => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 32 || (c > 126 && c < 160)) return true; } return false; };
    const profileOnly = (u) => {
      if (u.origin !== ORIGIN || u.username || u.password || u.hash) return false;
      const seg = u.pathname.split("/");
      if (seg.length !== 2 || seg[0] !== "") return false;
      const name = seg[1];
      if (!/^[A-Za-z0-9.]{1,80}$/.test(name) || name.startsWith(".") || name.endsWith(".") || name.includes("..")) return false;
      if (NOT_OWNERS.includes(name.toLowerCase()) || name.toLowerCase().endsWith(".php")) return false;
      const keys = [...u.searchParams.keys()];
      if (!keys.every((k) => k === "comment_id" || k === "__tn__" || k === "__cft__[0]")) return false;
      if (keys.filter((k) => k === "__tn__").length > 1) return false;
      if (keys.filter((k) => k === "__cft__[0]").length > 1) return false;
      const v = u.searchParams.getAll("comment_id");
      if (v.length !== 1) return false;
      const t = String(v[0]);
      return t.length >= 1 && t.length <= ${OPAQUE_MAX} && !control(t) && !LOOSE.test(t.trim()) && /[A-Za-z]/.test(t);
    };
    const rejected = {};
    const no = (r) => { rejected[r] = (rejected[r] || 0) + 1; };
    const kept = [];
    let unlabeled = 0;
    for (const row of all) {
      if (!String(row.getAttribute("aria-label") || "").trim()) { unlabeled++; continue; }
      if (row.parentElement && row.parentElement.closest(ROW)) { no("nested"); continue; }
      if (row.querySelectorAll(ROW).length) { no("contains-nested"); continue; }
      if (row.querySelectorAll("*").length > ${ROW_NODES}) { no("oversized"); continue; }
      const own = (x) => x.closest(WHOLE) === row;
      let bad = "", links = 0, id = "";
      for (const a of row.querySelectorAll("a[href]")) {
        const raw = String(a.getAttribute("href") || "");
        if (control(raw)) { bad = "malformed-link"; break; }
        let u;
        try { u = new URL(raw, at); } catch (e) { bad = "malformed-link"; break; }
        const ids = u.searchParams.getAll("comment_id");
        const reply = u.searchParams.has("reply_comment_id");
        if (!ids.length && !reply) continue;
        if (thread && !reply && own(a) && profileOnly(u)) continue;
        links++;
        if (!own(a)) { bad = "unowned-comment-link"; break; }
        if (u.origin !== ORIGIN || u.username || u.password) { bad = "off-origin-link"; break; }
        if (reply) { bad = "reply-row"; break; }
        if (ids.length !== 1 || !ID.test(ids[0])) { bad = "malformed-comment-id"; break; }
        if (id && id !== ids[0]) { bad = "ambiguous-comment-id"; break; }
        id = ids[0];
      }
      if (!bad && !links) bad = "no-comment-link";
      if (!bad && links > 1) bad = "multiple-comment-links";
      if (!bad) {
        const like = [];
        for (const b of row.querySelectorAll('button, [role="button"], a, [role="link"]')) {
          const said = String(b.textContent || "").trim();
          const label = b.getAttribute("aria-label");
          const called = label === null ? "" : String(label).trim();
          if (said.toLowerCase() !== "reply" && called.toLowerCase() !== "reply") continue;
          const button = b.tagName === "BUTTON" || b.getAttribute("role") === "button";
          like.push({ b, exact: button && said === "Reply" && (label === null || called === "Reply") });
        }
        if (!like.length) bad = "no-reply-control";
        else if (like.length > 1) bad = "multiple-reply-controls";
        else if (!like[0].exact) bad = "unclear-reply-control";
        else {
          const b = like[0].b;
          if (!own(b)) bad = "unowned-reply-control";
          else if (b.disabled === true || b.closest('[disabled], [aria-disabled="true"], [inert]')) bad = "disabled-reply-control";
          else if (b.closest('[hidden], [aria-hidden="true"]')) bad = "hidden-reply-control";
          else {
            const s = getComputedStyle(b);
            const r = b.getBoundingClientRect();
            if (s.pointerEvents === "none") bad = "disabled-reply-control";
            else if (s.display === "none" || s.visibility !== "visible" || Number(s.opacity) === 0 || !(r.width >= 2 && r.height >= 2)) bad = "hidden-reply-control";
          }
        }
      }
      if (bad) { no(bad); continue; }
      kept.push(id);
    }
    let structured = 0;${withIds ? " const found = [];" : ""}
    for (const id of kept) { if (named.has(id) && named.get(id).size === 1) structured++${withIds ? ", found.push(id)" : ""}; else no("duplicate-comment-id"); }
    if (String(location.href) !== at || location.origin !== ORIGIN || location.protocol !== "https:") return stop("navigated");
    return JSON.stringify({ v: 1, ok: true, candidates: all.length - unlabeled, structured, rejected${withIds ? ", ids: found" : ""} });
  } catch (e) {
    return stop("page-error");
  }
})()`;
}

/** The structure diagnostic's script: counts and reasons only. */
export const TARGETS_SCRIPT = targetsScript(false);
/** The same reading, also giving the structured rows' numbers, for facebookRouting() alone: they never leave this file. */
export const ROUTING_SCRIPT = targetsScript(true);

const NOTE =
  "Structure only, read once from the page already open. A structured row is not a target: the row's link is not known to be its timestamp, " +
  "whose post it is under is not known, and a button called Reply in the page's markup is not known to be one a person can see or use: nothing was checked against what a person sees. " +
  "Nothing was opened, pressed, typed, posted or stored.";

export type TargetsReport = {
  diagnostic: "facebook-target-structure";
  origin: typeof FB_ORIGIN;
  /** Never anything else: no trusted structural contract for either exists. */
  timestamps: "unverified";
  ownPost: "unverified";
  /** Always 0. This diagnostic declares nothing fit to reply to. */
  eligibleForPosting: 0;
  note: string;
} & (
  | { read: true; candidates: number; structured: number; unsupported: Partial<Record<RowReason, number>> }
  /** `side`: who said so. The browser's side is this code's own word; the page's is the page's answer, or that it had none to read. */
  | { read: false; side: "browser"; unsupported: PeekRefusal }
  | { read: false; side: "page"; unsupported: PageSaid }
);

const count = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

/**
 * What the page's script answered, read strictly: exactly the shape
 * TARGETS_SCRIPT writes, with counts that add up, or "unreadable". Nothing of
 * the answer is passed on but numbers and names this file already holds, and
 * a refusal is taken only from IN_PAGE_REASONS: never one of the browser's.
 */
export function readAnswer(value: unknown): { candidates: number; structured: number; unsupported: Partial<Record<RowReason, number>> } | { refused: PageSaid } {
  const unreadable = { refused: "unreadable" } as const;
  if (typeof value !== "string" || value.length > ANSWER_MAX) return unreadable;
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    return unreadable;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return unreadable;
  const a = v as Record<string, unknown>;
  if (a.v !== 1) return unreadable;
  if (a.ok === false) {
    const why = IN_PAGE_REASONS.find((r) => r === a.reason);
    return Object.keys(a).length === 3 && why ? { refused: why } : unreadable;
  }
  if (a.ok !== true || Object.keys(a).length !== 5) return unreadable;
  if (!count(a.candidates, MAX_ROWS) || !count(a.structured, a.candidates)) return unreadable;
  const r = a.rejected;
  if (!r || typeof r !== "object" || Array.isArray(r)) return unreadable;
  const unsupported: Partial<Record<RowReason, number>> = {};
  let sum = a.structured;
  for (const [k, n] of Object.entries(r)) {
    const why = ROW_REASONS.find((x) => x === k);
    if (!why || !count(n, a.candidates) || n === 0) return unreadable;
    unsupported[why] = n;
    sum += n;
  }
  return sum === a.candidates ? { candidates: a.candidates, structured: a.structured, unsupported } : unreadable;
}

/** The diagnostic, once: the tab already in front, if it is on FB_ORIGIN, read by TARGETS_SCRIPT. */
export async function facebookTargets(deps: BrowserDeps): Promise<TargetsReport> {
  const base = { diagnostic: "facebook-target-structure", origin: FB_ORIGIN, ...UNVERIFIED, note: NOTE } as const;
  const peek = await browserPeek(deps, FB_ORIGIN, TARGETS_SCRIPT);
  if ("refused" in peek) return { ...base, read: false, side: "browser", unsupported: peek.refused };
  const answer = readAnswer(peek.value);
  if ("refused" in answer) return { ...base, read: false, side: "page", unsupported: answer.refused };
  return { ...base, read: true, ...answer };
}

// --- the no-send routing preview: structured rows against the owner's handled ledger ---

/** ROUTING_SCRIPT's answer at its longest: the counts, and every row's number (25 digits, quoted, a comma). */
const ROUTING_MAX = ANSWER_MAX + MAX_ROWS * 28;

/**
 * What ROUTING_SCRIPT answered, read strictly: exactly readAnswer()'s shape
 * plus `ids`, one numeric comment ID per structured row, none twice, each in
 * the handled ledger's one spelling (isCommentId). Anything else is
 * "unreadable". A refusal is read exactly as readAnswer() reads one.
 */
export function readRoutingAnswer(value: unknown): { candidates: number; structured: number; unsupported: Partial<Record<RowReason, number>>; ids: string[] } | { refused: PageSaid } {
  const unreadable = { refused: "unreadable" } as const;
  if (typeof value !== "string" || value.length > ROUTING_MAX) return unreadable;
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    return unreadable;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return unreadable;
  const { ids, ...rest } = v as Record<string, unknown>;
  if (rest.ok !== true) {
    if ("ids" in (v as object)) return unreadable;
    // ok !== true, so readAnswer() can only refuse here; pass on exactly the refusal, never a success shape.
    const said = readAnswer(value);
    return "refused" in said ? { refused: said.refused } : unreadable;
  }
  if (!Array.isArray(ids) || ids.length > MAX_ROWS || !ids.every(isCommentId) || new Set(ids).size !== ids.length) return unreadable;
  const counts = readAnswer(JSON.stringify(rest));
  if ("refused" in counts || counts.structured !== ids.length) return unreadable;
  return { ...counts, ids: [...ids] };
}

/** Always so: the ledger and the page are read apart, and neither says when a comment was made. */
export const ROUTING_UNVERIFIED = { ...UNVERIFIED, freshness: "unverified" } as const;

const ROUTING_NOTE =
  "A preview only, read once from the page already open and the owner's handled ledger. `handled` counts structured rows whose comment the owner marked by hand; " +
  "`unhandled` counts the rest. Neither is a target: whose post a row is under, when it was made, whether its Reply works and whether either changed between the two readings " +
  "are not known. No comment's number is given. Nothing was opened, pressed, typed, posted or stored.";

export type RoutingReport = {
  diagnostic: "facebook-routing-preview";
  origin: typeof FB_ORIGIN;
  timestamps: "unverified";
  ownPost: "unverified";
  freshness: "unverified";
  /** Always 0: an unhandled row is not one to reply to. */
  eligibleForPosting: 0;
  note: string;
} & (
  | { read: true; candidates: number; structured: number; handled: number; unhandled: number; unsupported: Partial<Record<RowReason, number>> }
  | { read: false; side: "browser"; unsupported: PeekRefusal }
  | { read: false; side: "page"; unsupported: PageSaid }
);

/**
 * The preview, once: the front tab read by ROUTING_SCRIPT, each structured
 * row's number looked up in `handled` (the owner's ledger IDs, read by the
 * caller) by exact equality. Only the two counts leave: the numbers are
 * dropped here.
 */
export async function facebookRouting(deps: BrowserDeps, handled: ReadonlySet<string>): Promise<RoutingReport> {
  const base = { diagnostic: "facebook-routing-preview", origin: FB_ORIGIN, ...ROUTING_UNVERIFIED, note: ROUTING_NOTE } as const;
  const peek = await browserPeek(deps, FB_ORIGIN, ROUTING_SCRIPT);
  if ("refused" in peek) return { ...base, read: false, side: "browser", unsupported: peek.refused };
  const answer = readRoutingAnswer(peek.value);
  if ("refused" in answer) return { ...base, read: false, side: "page", unsupported: answer.refused };
  const done = answer.ids.filter((id) => handled.has(id)).length;
  return { ...base, read: true, candidates: answer.candidates, structured: answer.structured, handled: done, unhandled: answer.structured - done, unsupported: answer.unsupported };
}
