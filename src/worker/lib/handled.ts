/**
 * The owner's handled ledger: Facebook comments the owner has said, by hand,
 * are dealt with.
 *
 * What an entry means is narrow on purpose. `status: "manual"` says the owner
 * marked it; it does not say a reply was posted, that the comment still
 * exists, or that anyone looked at Facebook at all. Nothing here reads
 * Facebook, and nothing here writes any other status: a "verified posted"
 * mark would need a real readback of the posted reply, which this does not do.
 *
 * Pure: no storage and no clock of its own, so Node tests it directly. The
 * state host (lib/state-host.ts) keeps the ledger; routes/handled.ts is the
 * only way in, and it takes the comment from the owner's own request, never
 * from a model's tool call.
 */

/** A ledger holds at most this many. Full, it refuses: it never drops an old one to make room. */
export const HANDLED_MAX = 1000;
/** The most one request may mark. */
export const TARGETS_MAX = 50;
const TARGET_MAX_CHARS = 2048;

/** A Facebook comment's number, in one spelling only: no leading zero, so one comment is one key. */
const ID = /^[1-9]\d{4,24}$/;
export const isCommentId = (s: unknown): s is string => typeof s === "string" && ID.test(s);

/**
 * A post known only by an opaque `pfbid0…` token, in the one address shape
 * seen live: `/<owner>/posts/<pfbid>`. Its key is `pfbid:<owner>:<pfbid>`,
 * binding that exact owner path segment and that exact token, compared as
 * text: never lowered, trimmed or cleaned. Only a post may have such a key;
 * a comment, reply, parent comment, page or author is only ever numeric
 * (isCommentId), and no opaque key is ever one (it holds letters and ":").
 *
 * The owner segment is part of the key only. It is never evidence of who
 * owns the post: that is still a numeric ID from its own verified source.
 */
const PFBID = /^pfbid0[0-9A-Za-z]{20,110}$/;
/** First path segments that are not a page's or person's own address, in any letter case. */
export const NOT_OWNERS: ReadonlySet<string> = new Set([
  "home.php", "groups", "pages", "pg", "watch", "events", "marketplace", "gaming", "notifications", "messages", "friends", "bookmarks",
  "photo", "photos", "permalink", "story", "posts", "profile", "settings", "search", "hashtag", "reel", "reels", "stories", "people",
  "login", "checkpoint", "recover", "help", "policies", "privacy", "share", "sharer", "dialog", "plugins", "ads", "business", "media",
  "video", "videos", "live", "me",
]);
const isOwnerSegment = (s: string): boolean =>
  /^[A-Za-z0-9.]{1,80}$/.test(s) && !s.startsWith(".") && !s.endsWith(".") && !s.includes("..") && !NOT_OWNERS.has(s.toLowerCase()) && !/\.php$/i.test(s);
/** The opaque key for this owner segment and token, or null when either is not one. */
export const opaquePostKey = (owner: string, token: string): string | null => (isOwnerSegment(owner) && PFBID.test(token) ? `pfbid:${owner}:${token}` : null);
export const isOpaquePostKey = (s: unknown): s is string => {
  if (typeof s !== "string") return false;
  const p = s.split(":");
  return p.length === 3 && p[0] === "pfbid" && opaquePostKey(p[1]!, p[2]!) === s;
};
/** A post's key: its numeric ID, or its opaque key. */
export const isPostKey = (s: unknown): s is string => isCommentId(s) || isOpaquePostKey(s);

export interface HandledEntry {
  id: string;
  /** Marked by the owner's own hand. The only status this code writes. */
  status: "manual";
  /** When the owner marked it, by the ledger's clock: not when the comment was made. */
  notedAt: number;
}

/** Where a person's ledger is kept. */
export const handledKey = (person: string): string => {
  if (!person) throw new Error("a handled ledger is someone's");
  return `handled:facebook:${person}`;
};

/**
 * The one comment a target names, or why it names none.
 *
 * A target is the comment's numeric ID, or an https link on facebook.com
 * carrying exactly one numeric `comment_id`. Anything that could mean two
 * comments is refused rather than guessed at: a link to a reply carries both
 * the comment's number and the reply's. Nothing is fetched: this only reads
 * the text it was given.
 */
export function commentIdOf(target: unknown): { id: string } | { error: string } {
  if (typeof target !== "string") return { error: "give the comment as text: its link, or its numeric ID in quotes (a bare number can lose digits)" };
  const t = target.trim();
  if (!t) return { error: "give the comment's link or its numeric ID" };
  if (t.length > TARGET_MAX_CHARS) return { error: "that is too long to be a comment's link" };
  // Before any parsing: URL parsing drops a tab or a line break inside a link, which would join two numbers into one.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(t)) return { error: "that has a tab, a line break or another control character inside it: give the link or the ID on its own" };
  if (/^\d+$/.test(t)) return ID.test(t) ? { id: t } : { error: "a comment's ID is 5 to 25 digits, with no leading zero" };
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return { error: "that is neither a numeric comment ID nor a link: a link starts with https://" };
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || u.port) return { error: "a comment's link is a plain https://…facebook.com/… address" };
  if (host !== "facebook.com" && !host.endsWith(".facebook.com")) return { error: "that link is not on facebook.com" };
  if (u.searchParams.has("reply_comment_id")) return { error: "that link points at a reply as well as a comment: give the numeric ID of the one you mean" };
  const ids = u.searchParams.getAll("comment_id");
  if (ids.length === 0) return { error: "that link names no comment: it has no comment_id" };
  if (ids.length > 1) return { error: "that link names more than one comment_id" };
  if (!ID.test(ids[0]!)) return { error: "that link's comment_id is not numeric: give the comment's numeric ID" };
  return { id: ids[0]! };
}

/**
 * A stored ledger, read strictly: nothing stored yet (undefined) is an empty
 * ledger, and anything else must be exactly what this code writes, or it
 * throws. A list of at most HANDLED_MAX entries, each exactly
 * {id, status: "manual", notedAt}, no comment twice.
 *
 * It throws rather than reading what it can: a damaged ledger read as empty,
 * or with the bad entries left out, would say "not handled" of marks that
 * were made, and the next write would replace the stored value with that
 * reading. Callers read before they write, so a throw here means nothing is
 * written. The message says what is wrong and where, never what was stored.
 */
export function readLedger(raw: unknown): HandledEntry[] {
  if (raw === undefined) return [];
  const bad = (why: string): never => {
    throw new Error(`handled ledger: what is stored is not a ledger (${why}); nothing was read or written`);
  };
  if (!Array.isArray(raw)) return bad("not a list");
  if (raw.length > HANDLED_MAX) return bad(`more than ${HANDLED_MAX} entries`);
  const seen = new Set<string>();
  const out: HandledEntry[] = [];
  for (const [at, e] of raw.entries()) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return bad(`entry ${at} is not an entry`);
    const { id, status, notedAt } = e as Record<string, unknown>;
    const keys = Object.keys(e);
    if (keys.length !== 3 || !keys.every((k) => k === "id" || k === "status" || k === "notedAt")) return bad(`entry ${at} does not hold exactly id, status and notedAt`);
    if (!isCommentId(id)) return bad(`entry ${at} has no comment's ID`);
    if (status !== "manual") return bad(`entry ${at} has a status that is not manual`);
    if (typeof notedAt !== "number" || !Number.isSafeInteger(notedAt) || notedAt < 0) return bad(`entry ${at} has no time`);
    if (seen.has(id)) return bad(`entry ${at} repeats a comment`);
    seen.add(id);
    out.push({ id, status: "manual", notedAt });
  }
  return out;
}

export type Marked =
  | { ok: true; next: HandledEntry[]; added: string[]; already: string[] }
  | { ok: false; error: string; full?: true };

/**
 * The ledger with these comments marked. All of them or none: one bad ID, or
 * no room for every new one, and nothing changes. One already there stays as
 * it was first marked, and is reported as `already`.
 */
export function markHandled(ledger: readonly HandledEntry[], ids: readonly unknown[], now: number): Marked {
  if (ids.length === 0) return { ok: false, error: "nothing to mark" };
  if (ids.length > TARGETS_MAX) return { ok: false, error: `at most ${TARGETS_MAX} comments at a time` };
  const have = new Set(ledger.map((e) => e.id));
  const added: string[] = [];
  const already: string[] = [];
  for (const id of ids) {
    if (!isCommentId(id)) return { ok: false, error: "not a comment's numeric ID" };
    if (added.includes(id) || already.includes(id)) continue;
    (have.has(id) ? already : added).push(id);
  }
  if (ledger.length + added.length > HANDLED_MAX) {
    return { ok: false, full: true, error: `the handled ledger is full (${HANDLED_MAX}): nothing was marked. Remove ones you no longer need first; none is dropped for you` };
  }
  return { ok: true, next: [...ledger, ...added.map((id): HandledEntry => ({ id, status: "manual", notedAt: now }))], added, already };
}
