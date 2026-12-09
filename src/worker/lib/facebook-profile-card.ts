/**
 * A read-only corroboration, from the configured page's own profile view, that
 * each configured post is shown there in exactly one post card, and that the
 * card's post owner, the signed-in account and the configured page are one
 * numeric ID. Evidence only: reported by the owner's no-send preflight
 * (lib/facebook-replies-runtime.ts) and read by nothing else. It is not
 * counted in readiness, enable, the scheduler, the source or the sender, and
 * it grants nothing: circumstantial ownership is never a permission.
 *
 * Transport: browserPeekTab only (one Runtime.evaluate on the tab already in
 * front, then that tab listed again and required unchanged). No input of any
 * kind, no navigation, no domain enabled.
 *
 * What only the real page's markup can say is in `ProfileCardContracts`. They
 * only locate elements; every decision is this file's. The production value,
 * PROFILE_CARD_CONTRACTS, is null, and profileCardProof() given null refuses
 * "profile-card-unverified" before any browser deps are even made.
 *
 * What is evidence, and what is not:
 *   - The tab's route is a precondition only (a profile view, not a thread,
 *     comment or notification address). Anyone can view any profile.
 *   - The insights control only anchors a card. It is never proof: admins and
 *     editors see it too.
 *   - The post binding is structural: the card's own links (outside every
 *     comment article) must resolve to exactly one post key, equal character
 *     for character to the configured key, and no other card may link to it.
 *     Comment links only check the card is consistent with itself.
 *   - No words of the page are read at all: no comment text, no "Author"
 *     badge, no display name, no label.
 *   - Ownership is corroborated only when the card's post owner and the
 *     signed-in account each read as one numeric profile.php ID, and both equal
 *     the configured page ID. A vanity address is not guessed to be a number.
 *
 * profileCardDiagnostic() is the owner's explicit one-post reading of the same
 * view (routes/facebook-replies.ts, {"action": "profile-card"}), needing no
 * saved config. Its page ID and post key are lookups only: what the tab's
 * route and the cards' links are compared with. With no contracts it still
 * reads, structure only (the route, the top-level articles and their links,
 * never the account, insights or owner), and says the owner binding is
 * unverified. Its answer, like this file's other, grants nothing.
 */
import { browserPeekTab, type BrowserDeps } from "./browser.ts";
import { AUTH_PATHS, FB_ORIGIN } from "./facebook-targets.ts";
import { isCommentId, isPostKey } from "./handled.ts";
import { linkOf, postKeyOfThread } from "./facebook-notification-proof.ts";

/**
 * Each the source of one function, run in the page inside this file's own
 * checks:
 *   insights()      → the visible insights controls (an array-like of elements)
 *   postOwner(card) → the element in the card that names the post's owner
 *   account()       → the element in the top bar or navigation that names the signed-in account
 * Anything not an element: unreadable, and refused.
 */
export interface ProfileCardContracts {
  readonly insights: string;
  readonly postOwner: string;
  readonly account: string;
}

/**
 * The production contracts: none. No element has been checked against a
 * cleaned fixture of the real profile view. Replacing this is a reviewed code
 * change, with that fixture beside its test. There is no flag, setting or
 * stored value that stands in for it.
 */
export const PROFILE_CARD_CONTRACTS: ProfileCardContracts | null = null;

/** The most top-level articles one reading may hold. More: refused, never cut short. */
export const CARDS_MAX = 60;
/** The most links one card may hold, of each kind. More: refused, never cut short. */
export const LINKS_MAX = 200;
/** The most insights controls one reading may hold. */
const INSIGHTS_MAX = 200;
/** The longest answer read from a page. */
const ANSWER_MAX = 4_000_000;
/** The longest link read. */
const HREF_MAX = 2048;
/** The most posts one check covers (the same as the coordinator's POSTS_MAX). */
const POSTS_MAX = 50;

const PAGE_REASONS = [
  "not-top-frame",
  "off-origin",
  "auth-or-checkpoint",
  "page-loading",
  "navigated",
  "page-error",
  "surface-covered",
  "account-unreadable",
  "account-off-bar",
  "insights-unreadable",
  "page-too-large",
] as const;
type PageReason = (typeof PAGE_REASONS)[number];

/** Why the whole reading gave no per-post answer, or "read" when it did. */
export const PROFILE_CARD_REASONS = [
  // request
  "bad-page-id",
  "bad-post-id",
  "profile-card-unverified",
  // browser
  "browser-unreachable",
  "no-tab",
  "no-answer",
  "tab-changed",
  // the reading
  "unreadable",
  ...PAGE_REASONS,
  "address-changed",
  "not-profile-view",
  "not-own-profile",
  "account-not-numeric",
  "account-not-page",
  "read",
] as const;
export type ProfileCardReason = (typeof PROFILE_CARD_REASONS)[number];

/** Each configured post's answer. Only "corroborated" says the evidence agreed; it still permits nothing. */
export const POST_CARD_REASONS = [
  "no-card",
  "many-cards",
  "no-insights",
  "card-unbounded",
  "card-key-unclear",
  "card-mixed",
  "owner-unreadable",
  "owner-off-card",
  "owner-not-numeric",
  "not-owner",
  "corroborated",
] as const;
export type PostCardReason = (typeof POST_CARD_REASONS)[number];

export interface ProfileCardProof {
  /** Always: this is evidence, never a permission. */
  evidenceOnly: true;
  outcome: "refused" | "read";
  reason: ProfileCardReason;
  /** One per configured post, in the configured order; empty unless read. Keys are the configured ones only. */
  posts: { postId: string; outcome: "refused" | "corroborated"; reason: PostCardReason }[];
}

/** The one post's structural binding, from links alone: "bound" is one card whose own links name exactly that key and whose comment links name no other. */
export const CARD_BINDINGS = ["no-card", "many-cards", "card-key-unclear", "card-mixed", "bound"] as const;
export type CardBinding = (typeof CARD_BINDINGS)[number];

/** Why the diagnostic gave no reading: the proof's own reasons, and no browser at all. */
export type DiagnosticReason = ProfileCardReason | "no-browser";

/**
 * The owner's one-post diagnostic. Every field is always present.
 *   mode    "structure": no contracts, so no account, insights or owner was read; "owner": all three were.
 *   postId  the requested key, only once it is a valid key; else null.
 *   view    the tab's profile route: "numeric" (profile.php, its id equal to the page ID) or "vanity"; null unless read.
 *   counts  null unless read. cards: top-level articles. holders: those whose own or comment links name the key.
 *           ownKeys, otherKeys: for the one holder only (else null), the distinct posts its own links name
 *           (an unkeyable link counts as one) and the distinct posts other than the key its comment links name.
 *   binding null unless read.
 *   owner   null unless read; else refused "profile-card-unverified" in structure mode, or the account's
 *           refusal, or the proof's own per-post answer.
 */
export interface ProfileCardDiagnostic {
  noSend: true;
  evidenceOnly: true;
  mode: "structure" | "owner";
  outcome: "refused" | "read";
  reason: DiagnosticReason;
  postId: string | null;
  view: "numeric" | "vanity" | null;
  counts: { cards: number; holders: number; ownKeys: number | null; otherKeys: number | null } | null;
  binding: CardBinding | null;
  owner: { outcome: "refused" | "corroborated"; reason: PostCardReason | "profile-card-unverified" | "account-not-numeric" | "account-not-page" } | null;
}

// ——— in the page ———

/**
 * One synchronous script, written without a backslash. It reads no words of
 * the page: only structure, visibility and link addresses. Its answer is JSON:
 * a reason, or the address, the account's profile link, and for each
 * top-level article its insights count, its own links, its comment links and
 * (for a card with exactly one own insights control) its owner's profile link.
 *
 * Given null (structure only) it runs no contract at all: the account is null,
 * no insights control is counted and no owner is read.
 */
export function profileCardScript(c: ProfileCardContracts | null): string {
  const who = c
    ? `const account = (${c.account})();
    if (!isEl(account) || !shown(account) || !document.documentElement.contains(account)) return stop("account-unreadable");
    if (!account.closest(BAR) || account.closest(WHOLE) || account.closest(MODAL)) return stop("account-off-bar");
    const me = profileLink(account);
    if (me === null) return stop("account-unreadable");
    const found = (${c.insights})();
    if (!found || typeof found !== "object" || typeof found.length !== "number" || found.length > ${INSIGHTS_MAX}) return stop("insights-unreadable");
    const marks = [];
    for (let i = 0; i < found.length; i++) {
      if (!isEl(found[i])) return stop("insights-unreadable");
      if (shown(found[i])) marks.push(found[i]);
    }`
    : `const me = null;
    const marks = [];`;
  const ownerOf = c
    ? `if (insights === 1 && nested === 0) {
        const o = (${c.postOwner})(art);
        if (!isEl(o) || !shown(o)) owner = "owner-unreadable";
        else if (!art.contains(o) || o.closest(WHOLE) !== art || o.closest(BAR) || o === account || o.contains(account) || account.contains(o)) owner = "owner-off-card";
        else {
          const h = profileLink(o);
          owner = h === null ? "owner-unreadable" : { href: h };
        }
      }`
    : "";
  return `(() => { /*proof:card*/
  const ORIGIN = ${JSON.stringify(FB_ORIGIN)};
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
    const MODAL = '[role="dialog"][aria-modal="true"]';
    const BAR = '[role="banner"], [role="navigation"]';
    const shown = (e) => {
      if (e.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return s.display !== "none" && s.visibility === "visible" && Number(s.opacity) !== 0 && r.width >= 1 && r.height >= 1;
    };
    const isEl = (e) => !!e && typeof e === "object" && typeof e.getBoundingClientRect === "function" && typeof e.closest === "function" && typeof e.getAttribute === "function" && typeof e.contains === "function";
    for (const d of document.querySelectorAll(MODAL)) if (shown(d)) return stop("surface-covered");
    const abs = (a) => {
      try { return new URL(String(a.getAttribute("href") || ""), at).href; } catch (e) { return null; }
    };
    const profileLink = (e) => {
      let link = e.closest("a[href]");
      if (!link) {
        const own = e.querySelectorAll("a[href]");
        if (own.length !== 1) return null;
        link = own[0];
      }
      return abs(link);
    };
    ${who}
    const cards = [];
    for (const art of document.querySelectorAll(WHOLE)) {
      if (art.parentElement && art.parentElement.closest(WHOLE)) continue;
      if (cards.length >= ${CARDS_MAX}) return stop("page-too-large");
      let insights = 0;
      let nested = 0;
      for (const m of marks) if (art.contains(m)) { if (m.closest(WHOLE) === art) insights++; else nested++; }
      const links = [];
      const comments = [];
      for (const a of art.querySelectorAll("a[href]")) {
        const href = abs(a);
        let u = null;
        try { u = href === null ? null : new URL(href); } catch (e) { u = null; }
        if (u && (u.searchParams.has("comment_id") || u.searchParams.has("reply_comment_id"))) comments.push(href);
        else if (a.closest(WHOLE) === art) links.push(href);
        if (links.length > ${LINKS_MAX} || comments.length > ${LINKS_MAX}) return stop("page-too-large");
      }
      let owner = null;
      ${ownerOf}
      cards.push({ insights, nested, links, comments, owner });
    }
    if (String(location.href) !== at || location.origin !== ORIGIN) return stop("navigated");
    return JSON.stringify({ v: 1, ok: true, href: at, got: { account: me, cards } });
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
const hrefOk = (v: unknown): v is string => typeof v === "string" && v.length <= HREF_MAX;
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= INSIGHTS_MAX;

type Owner = null | "owner-unreadable" | "owner-off-card" | { href: string };
type Card = { insights: number; nested: number; links: (string | null)[]; comments: string[]; owner: Owner };
/** account is null only in a structure-only reading, and a string otherwise. */
type Got = { account: string | null; cards: Card[] };

function readCard(v: unknown): Card | null {
  if (!plain(v) || !keysAre(v, ["insights", "nested", "links", "comments", "owner"])) return null;
  const { insights, nested, links, comments, owner } = v;
  if (!count(insights) || !count(nested)) return null;
  if (!Array.isArray(links) || links.length > LINKS_MAX || !links.every((l) => l === null || hrefOk(l))) return null;
  if (!Array.isArray(comments) || comments.length > LINKS_MAX || !comments.every(hrefOk)) return null;
  let o: Owner;
  if (owner === null || owner === "owner-unreadable" || owner === "owner-off-card") o = owner;
  else if (plain(owner) && keysAre(owner, ["href"]) && hrefOk(owner.href)) o = { href: owner.href };
  else return null;
  if (o !== null && !(insights === 1 && nested === 0)) return null;
  return { insights, nested, links: links as (string | null)[], comments: comments as string[], owner: o };
}

type Read = { ok: true; href: string; got: Got } | { ok: false; reason: PageReason | "unreadable" };
/** `structural`: the answer of profileCardScript(null), whose account must be null and whose cards hold no insights or owner. */
function readAnswer(raw: unknown, structural = false): Read {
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
    const why = PAGE_REASONS.find((r) => r === v.reason);
    return keysAre(v, ["v", "ok", "reason"]) && why ? { ok: false, reason: why } : unreadable;
  }
  if (v.ok !== true || !keysAre(v, ["v", "ok", "href", "got"]) || !hrefOk(v.href)) return unreadable;
  const g = v.got;
  if (!plain(g) || !keysAre(g, ["account", "cards"]) || !(structural ? g.account === null : hrefOk(g.account)) || !Array.isArray(g.cards) || g.cards.length > CARDS_MAX) return unreadable;
  const cards: Card[] = [];
  for (const c of g.cards) {
    const card = readCard(c);
    if (!card || (structural && (card.insights !== 0 || card.nested !== 0 || card.owner !== null))) return unreadable;
    cards.push(card);
  }
  return { ok: true, href: v.href, got: { account: g.account as string | null, cards } };
}

/**
 * The one numeric ID a profile link names, or null: profile.php with exactly
 * one canonical numeric `id`, https on FB_ORIGIN, no credentials, no fragment.
 * A vanity address is not a number, and is never looked up as one.
 */
export function numericIdOf(href: unknown): string | null {
  if (!hrefOk(href)) return null;
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.origin !== FB_ORIGIN || u.username || u.password || u.hash || u.pathname !== "/profile.php") return null;
  const ids = u.searchParams.getAll("id");
  return ids.length === 1 && isCommentId(ids[0]) ? ids[0]! : null;
}

/**
 * Whether the tab's own address is a profile view, and whose when it says:
 * no thread, comment, reply or sign-in, and either profile.php with one
 * numeric id or a one-segment address. A precondition only, never proof.
 */
export function profileView(href: string): { ok: false } | { ok: true; id: string | null } {
  const l = linkOf(href);
  if (l.kind !== "unrelated" || l.thread !== null) return { ok: false };
  const u = new URL(href);
  if (u.hash) return { ok: false };
  if (u.pathname === "/profile.php") {
    const id = numericIdOf(href);
    return id ? { ok: true, id } : { ok: false };
  }
  const m = /^\/([A-Za-z0-9.]{1,80})\/?$/.exec(u.pathname);
  if (!m || m[1]!.startsWith(".") || m[1]!.includes("..") || /\.php$/i.test(m[1]!)) return { ok: false };
  return { ok: true, id: null };
}

/** "?" stands for a link whose post cannot be keyed exactly. */
const UNCLEAR = "?";

/** The post keys a card's own links name. Off-origin, sign-in and threadless links name none. */
function ownKeys(links: (string | null)[]): Set<string> {
  const out = new Set<string>();
  for (const href of links) {
    if (href === null) {
      out.add(UNCLEAR);
      continue;
    }
    const l = linkOf(href);
    if (l.kind === "unrelated" && l.thread !== null) out.add(postKeyOfThread(l.thread) ?? UNCLEAR);
  }
  return out;
}

/** The post keys a card's comment and reply links sit under, read with those two numbers set aside. */
function commentKeys(comments: string[]): Set<string> {
  const out = new Set<string>();
  for (const href of comments) {
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      out.add(UNCLEAR);
      continue;
    }
    u.searchParams.delete("comment_id");
    u.searchParams.delete("reply_comment_id");
    const l = linkOf(u.href);
    out.add(l.kind === "unrelated" && l.thread !== null ? (postKeyOfThread(l.thread) ?? UNCLEAR) : UNCLEAR);
  }
  return out;
}

/** One configured post, against every top-level article read. */
function judge(post: string, pageId: string, cards: { card: Card; own: Set<string>; under: Set<string> }[]): PostCardReason {
  const holders = cards.filter((c) => c.own.has(post) || c.under.has(post));
  if (holders.length === 0) return "no-card";
  if (holders.length > 1) return "many-cards";
  const { card, own, under } = holders[0]!;
  if (card.insights === 0 && card.nested === 0) return "no-insights";
  if (card.insights !== 1 || card.nested !== 0) return "card-unbounded";
  if (own.size !== 1 || !own.has(post)) return "card-key-unclear";
  for (const k of under) if (k !== post) return "card-mixed";
  const o = card.owner;
  if (o === null || o === "owner-unreadable") return "owner-unreadable";
  if (o === "owner-off-card") return "owner-off-card";
  const id = numericIdOf(o.href);
  if (!id) return "owner-not-numeric";
  return id === pageId ? "corroborated" : "not-owner";
}

type Keyed = { card: Card; own: Set<string>; under: Set<string> };

/** One post's binding from links alone, and its counts. Insights and owner are not looked at. */
function bindingOf(post: string, cards: Keyed[]): { binding: CardBinding; holders: number; ownKeys: number | null; otherKeys: number | null } {
  const holders = cards.filter((c) => c.own.has(post) || c.under.has(post));
  if (holders.length !== 1) return { binding: holders.length === 0 ? "no-card" : "many-cards", holders: holders.length, ownKeys: null, otherKeys: null };
  const { own, under } = holders[0]!;
  const otherKeys = [...under].filter((k) => k !== post).length;
  const binding: CardBinding = own.size !== 1 || !own.has(post) ? "card-key-unclear" : otherKeys > 0 ? "card-mixed" : "bound";
  return { binding, holders: 1, ownKeys: own.size, otherKeys };
}

/** The contracts as given, when all three are non-empty words; else null. */
function usable(contracts: ProfileCardContracts | null): ProfileCardContracts | null {
  if (!contracts) return null;
  const { insights, postOwner, account } = contracts;
  if (typeof insights !== "string" || typeof postOwner !== "string" || typeof account !== "string" || !insights.trim() || !postOwner.trim() || !account.trim()) return null;
  return { insights, postOwner, account };
}

// ——— the proof ———

/**
 * `browser` is called at most once, only after the request and the contracts
 * pass, so no deps are made for a check that cannot run.
 */
export async function profileCardProof(browser: () => BrowserDeps, target: { pageId: string; postIds: readonly string[] }, contracts: ProfileCardContracts | null): Promise<ProfileCardProof> {
  const refuse = (reason: ProfileCardReason): ProfileCardProof => ({ evidenceOnly: true, outcome: "refused", reason, posts: [] });
  const pageId = target?.pageId;
  const posts = target?.postIds;
  if (!isCommentId(pageId)) return refuse("bad-page-id");
  if (!Array.isArray(posts) || posts.length === 0 || posts.length > POSTS_MAX || !posts.every(isPostKey) || new Set(posts).size !== posts.length) return refuse("bad-post-id");
  const c = usable(contracts);
  if (!c) return refuse("profile-card-unverified");

  const r = await browserPeekTab(browser(), FB_ORIGIN, profileCardScript(c));
  if ("refused" in r) return refuse(r.refused);
  const a = readAnswer(r.value);
  if (!a.ok) return refuse(a.reason);
  if (a.href !== r.tab.url) return refuse("address-changed");
  const view = profileView(a.href);
  if (!view.ok) return refuse("not-profile-view");
  if (view.id !== null && view.id !== pageId) return refuse("not-own-profile");
  const me = numericIdOf(a.got.account);
  if (!me) return refuse("account-not-numeric");
  if (me !== pageId) return refuse("account-not-page");

  const cards = a.got.cards.map((card) => ({ card, own: ownKeys(card.links), under: commentKeys(card.comments) }));
  return {
    evidenceOnly: true,
    outcome: "read",
    reason: "read",
    posts: posts.map((postId) => {
      const reason = judge(postId, pageId, cards);
      return { postId, outcome: reason === "corroborated" ? "corroborated" : "refused", reason };
    }),
  };
}

// ——— the owner's one-post diagnostic ———

/**
 * One reading of the front tab about one post, needing no saved config. The
 * page ID and post key are lookups only, compared with the tab's route and
 * the cards' links; neither is trusted as who anyone is, and nothing here
 * makes a send, a claim, a draft or a stored value possible. `browser` is
 * called at most once, only after the request passes; null is "no-browser".
 * With no usable contracts the reading is structure only (profileCardScript(null)).
 */
export async function profileCardDiagnostic(browser: (() => BrowserDeps) | null, target: { pageId: unknown; postId: unknown }, contracts: ProfileCardContracts | null): Promise<ProfileCardDiagnostic> {
  const c = usable(contracts);
  const mode = c ? "owner" : "structure";
  const pageId = target?.pageId;
  const key = target?.postId;
  const postId = isPostKey(key) ? key : null;
  const refuse = (reason: DiagnosticReason): ProfileCardDiagnostic => ({ noSend: true, evidenceOnly: true, mode, outcome: "refused", reason, postId, view: null, counts: null, binding: null, owner: null });
  if (!isCommentId(pageId)) return refuse("bad-page-id");
  if (postId === null) return refuse("bad-post-id");
  if (!browser) return refuse("no-browser");

  const r = await browserPeekTab(browser(), FB_ORIGIN, profileCardScript(c));
  if ("refused" in r) return refuse(r.refused);
  const a = readAnswer(r.value, !c);
  if (!a.ok) return refuse(a.reason);
  if (a.href !== r.tab.url) return refuse("address-changed");
  const view = profileView(a.href);
  if (!view.ok) return refuse("not-profile-view");
  if (view.id !== null && view.id !== pageId) return refuse("not-own-profile");

  const cards = a.got.cards.map((card) => ({ card, own: ownKeys(card.links), under: commentKeys(card.comments) }));
  const b = bindingOf(postId, cards);
  let owner: ProfileCardDiagnostic["owner"];
  if (!c) owner = { outcome: "refused", reason: "profile-card-unverified" };
  else {
    const me = numericIdOf(a.got.account);
    if (!me) owner = { outcome: "refused", reason: "account-not-numeric" };
    else if (me !== pageId) owner = { outcome: "refused", reason: "account-not-page" };
    else {
      const reason = judge(postId, pageId, cards);
      owner = { outcome: reason === "corroborated" ? "corroborated" : "refused", reason };
    }
  }
  return {
    noSend: true,
    evidenceOnly: true,
    mode,
    outcome: "read",
    reason: "read",
    postId,
    view: view.id === null ? "vanity" : "numeric",
    counts: { cards: a.got.cards.length, holders: b.holders, ownKeys: b.ownKeys, otherKeys: b.otherKeys },
    binding: b.binding,
    owner,
  };
}
