/**
 * A read-only proof that the post a Facebook comment is under was written by
 * the identity the browser is signed in as: both read from the same surface,
 * in one synchronous evaluation, and matched exactly. Evidence only: it is
 * wired to no route, tool, routine, job or alarm, reads and writes no storage,
 * and gives back no name, key or ID.
 *
 * Transport: browserPeekTab only (one Runtime.evaluate on the tab already in
 * front, then that tab listed again and required unchanged). No input of any
 * kind; no domain enabled.
 *
 * What only the real page's markup can say is in `OwnerContracts`: which
 * element names the post's author, and which names the signed-in identity.
 * They only locate an element; every decision is this file's. The production
 * value, OWNER_CONTRACTS, is null, and ownerProof() given null refuses
 * "owner-unverified" before the browser is asked anything.
 *
 * Same surface: the surface is the one visible aria-modal dialog when there is
 * one (two or more: refused), else the document's body. The comment's row
 * (found by its own number) must be in it; the post's author element must be
 * shown, in it, outside the comment's row and outside every comment or reply
 * article, and outside the top bar; the account element must be shown, in the
 * page's own top bar or navigation (role banner or navigation), in no article
 * and not inside the surface dialog. Each must be, or sit inside, exactly one
 * profile link. The address is checked again at the end, and the tab listed
 * again after.
 *
 * Exact match: the visible names are equal, character for character, and the
 * identity keys taken from the profile links are equal: profile.php's one
 * numeric `id`, or the one path segment of a vanity address, never lowered or
 * cleaned. Keys of different forms (a number and a vanity name) are not
 * guessed to be one person: refused "identity-forms-differ".
 */
import { browserPeekTab, type BrowserDeps } from "./browser.ts";
import { FB_ORIGIN } from "./facebook-targets.ts";
import { isCommentId, isPostKey } from "./handled.ts";
import { PROOF_PAGE_REASONS, oneLine, onThread, proofFrame, readProofAnswer } from "./facebook-hover-proof.ts";

/**
 * Each the source of one function, run in the page inside this file's own
 * checks:
 *   postAuthor(surface, row, POST) → the element that names the post's author
 *   account()                      → the element that names the signed-in identity
 * null, or anything not an element: unreadable, and refused.
 */
export interface OwnerContracts {
  readonly postAuthor: string;
  readonly account: string;
}

/**
 * The production contracts: none. Neither element has been checked against a
 * cleaned fixture of the real page. Replacing this is a reviewed code change,
 * with that fixture beside its test. There is no flag, setting or stored value
 * that stands in for it.
 */
export const OWNER_CONTRACTS: OwnerContracts | null = null;

/** The longest name read. */
const NAME_MAX = 200;
/** The longest profile address read. */
const HREF_MAX = 2048;

const OWNER_PAGE_REASONS = [
  ...PROOF_PAGE_REASONS,
  "many-surfaces",
  "comment-off-surface",
  "post-author-unreadable",
  "post-author-off-surface",
  "account-unreadable",
  "account-off-surface",
] as const;
type PageReason = (typeof OWNER_PAGE_REASONS)[number];

export const OWNER_REASONS = [
  // request
  "bad-post-id",
  "bad-comment-id",
  "owner-unverified",
  // browser
  "browser-unreachable",
  "no-tab",
  "no-answer",
  "tab-changed",
  // the reading
  "unreadable",
  ...OWNER_PAGE_REASONS,
  "unsupported-thread",
  "wrong-thread",
  "wrong-comment",
  "address-changed",
  // the match
  "identity-forms-differ",
  "not-owner",
  "owner",
] as const;
export type OwnerReason = (typeof OWNER_REASONS)[number];

export interface OwnerProof {
  /** refused: ownership not proved (a mismatch included). owner: names and identity keys match exactly. */
  outcome: "refused" | "owner";
  reason: OwnerReason;
  match: boolean;
}

// ——— in the page ———

const ownerBody = (authorFn: string, accountFn: string): string => `
      const MODAL = '[role="dialog"][aria-modal="true"]';
      const BAR = '[role="banner"], [role="navigation"]';
      const modals = [];
      for (const d of document.querySelectorAll(MODAL)) if (shown(d)) modals.push(d);
      if (modals.length > 1) return "many-surfaces";
      const surface = modals.length ? modals[0] : document.body;
      if (!surface || !surface.contains(row)) return "comment-off-surface";
      const isEl = (e) => !!e && typeof e === "object" && typeof e.getBoundingClientRect === "function" && typeof e.closest === "function" && typeof e.getAttribute === "function";
      const commentish = (art) => {
        for (const l of art.querySelectorAll("a[href]")) {
          if (l.closest(WHOLE) !== art) continue;
          let u;
          try { u = new URL(String(l.getAttribute("href") || ""), at); } catch (e) { return true; }
          if (u.searchParams.has("comment_id") || u.searchParams.has("reply_comment_id")) return true;
        }
        return false;
      };
      const inComment = (e) => {
        for (let x = e.closest(WHOLE); x; x = x.parentElement ? x.parentElement.closest(WHOLE) : null) if (commentish(x)) return true;
        return false;
      };
      const read = (e) => {
        let link = e.closest("a[href]");
        if (!link) {
          const own = e.querySelectorAll("a[href]");
          if (own.length !== 1) return null;
          link = own[0];
        }
        let u;
        try { u = new URL(String(link.getAttribute("href") || ""), at); } catch (x) { return null; }
        return { name: String(typeof e.innerText === "string" ? e.innerText : e.textContent || ""), href: u.href };
      };
      const author = (${authorFn})(surface, row, POST);
      if (!isEl(author) || !shown(author)) return "post-author-unreadable";
      if (!surface.contains(author) || row.contains(author) || inComment(author) || author.closest(BAR)) return "post-author-off-surface";
      const account = (${accountFn})();
      if (!isEl(account) || !shown(account) || !document.documentElement.contains(account)) return "account-unreadable";
      if (!account.closest(BAR) || account.closest(WHOLE) || account.closest(MODAL) || account === author || account.contains(author) || author.contains(account)) return "account-off-surface";
      const a = read(author);
      if (!a) return "post-author-unreadable";
      const b = read(account);
      if (!b) return "account-unreadable";
      return { surface: modals.length ? "dialog" : "page", author: a, account: b };`;

export const ownerScript = (post: string, id: string, c: OwnerContracts): string => proofFrame("owner", id, ownerBody(c.postAuthor, c.account), `\n  const POST = ${JSON.stringify(post)};`);

// ——— reading what the page answered ———

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};

/** Facebook paths that are not a person's or page's own address. */
const NOT_PROFILES = new Set(["home.php", "groups", "pages", "watch", "events", "marketplace", "gaming", "notifications", "messages", "friends", "bookmarks", "photo", "photo.php", "photos", "permalink.php", "story.php", "settings", "search", "hashtag", "reel", "reels", "stories", "people", "login", "checkpoint", "recover", "help", "policies", "privacy"]);

/**
 * The identity a profile link names, or null: `id:<n>` for profile.php's one
 * numeric id, `vanity:<segment>` for a one-segment address. Only https on
 * FB_ORIGIN, no credentials, no fragment. Never lowered or cleaned.
 */
export function identityOf(href: unknown): string | null {
  if (typeof href !== "string" || href.length > HREF_MAX) return null;
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.origin !== FB_ORIGIN || u.username || u.password || u.hash) return null;
  if (u.pathname === "/profile.php") {
    const ids = u.searchParams.getAll("id");
    return ids.length === 1 && isCommentId(ids[0]) ? `id:${ids[0]}` : null;
  }
  const m = /^\/([A-Za-z0-9.]{1,80})\/?$/.exec(u.pathname);
  if (!m || m[1]!.startsWith(".") || m[1]!.includes("..") || NOT_PROFILES.has(m[1]!.toLowerCase()) || /\.php$/i.test(m[1]!)) return null;
  return `vanity:${m[1]}`;
}

type Who = { name: string; key: string };
function readWho(v: unknown): Who | null {
  if (!plain(v) || !keysAre(v, ["name", "href"])) return null;
  if (!oneLine(v.name, NAME_MAX)) return null;
  const key = identityOf(v.href);
  return key ? { name: v.name, key } : null;
}

// ——— the proof ———

export async function ownerProof(deps: BrowserDeps, target: { postId: string; commentId: string }, contracts: OwnerContracts | null): Promise<OwnerProof> {
  const refuse = (reason: OwnerReason): OwnerProof => ({ outcome: "refused", reason, match: false });
  const post = target?.postId;
  const id = target?.commentId;
  // A post's number, or its opaque pfbid key (handled.ts isPostKey), matched against the tab's thread by onThread.
  if (!isPostKey(post)) return refuse("bad-post-id");
  if (!isCommentId(id) || id === post) return refuse("bad-comment-id");
  if (!contracts) return refuse("owner-unverified");
  const { postAuthor, account } = contracts;
  if (typeof postAuthor !== "string" || typeof account !== "string" || !postAuthor || !account) return refuse("owner-unverified");

  const r = await browserPeekTab(deps, FB_ORIGIN, ownerScript(post, id, { postAuthor, account }));
  if ("refused" in r) return refuse(r.refused);
  const a = readProofAnswer<PageReason>(r.value, OWNER_PAGE_REASONS);
  if (!a.ok) return refuse(a.reason);
  const off = onThread(a.href, r.tab.url, post, id);
  if (off) return refuse(off);
  const g = a.got;
  if (!plain(g) || !keysAre(g, ["surface", "author", "account"]) || (g.surface !== "dialog" && g.surface !== "page")) return refuse("unreadable");
  const author = readWho(g.author);
  if (!author) return refuse("post-author-unreadable");
  const me = readWho(g.account);
  if (!me) return refuse("account-unreadable");
  if (author.key.split(":")[0] !== me.key.split(":")[0]) return refuse("identity-forms-differ");
  if (author.name !== me.name || author.key !== me.key) return refuse("not-owner");
  return { outcome: "owner", reason: "owner", match: true };
}
