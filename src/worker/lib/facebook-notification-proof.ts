/**
 * A no-send proof that one Facebook notification, followed by hand, landed on
 * a thread showing exactly the comment it named. Pure: it reads only the
 * observation it is given. Nothing here opens, navigates, presses, types,
 * posts, stores or asks a browser anything, and no route, tool, routine, job
 * or alarm imports it. It is exercised by test/facebook-notification-proof.test.ts;
 * lib/facebook-exact-sender.ts and lib/facebook-source.ts (both unwired) use
 * only linkOf() and postKeyOfThread(), and the source NOTICES_MAX.
 *
 * What it is given (all from the caller, none checked against Facebook here):
 *   - `notices`: the notifications list as seen, each with its link (`href`)
 *     and, only where the caller knows them, an absolute `time` (ms since the
 *     epoch) and `unread` (true or false). Nothing is read from styling, an
 *     unread dot, relative times, notice words or labels: this file knows no
 *     such shape. An `unread` that was not given is "unknown", never false.
 *   - `followed`: which notice the owner followed (its index).
 *   - `ownPost`: the caller's own assertion that the followed notice is about
 *     the owner's post. Not proven here; missing is refused.
 *   - `landed`: the tab's address after following, and the raw answer of
 *     ROUTING_SCRIPT (lib/facebook-targets.ts) read there, so the landed rows
 *     are exactly the rows that diagnostic calls structured.
 *   - `now`: the clock.
 *
 * What it answers keeps four things apart: `evidence` (what the links and the
 * landed rows show), `unread`, `freshness` and `ownership` (what the caller
 * supplied, labelled as such), and `eligibleForPosting`, always 0. The
 * comment numbers are kept inside this function: none is in the answer.
 *
 * Every doubt is a refusal, the first that applies, in a fixed order.
 */
import { AUTH_PATHS, FB_ORIGIN, readRoutingAnswer } from "./facebook-targets.ts";
import { isCommentId, opaquePostKey } from "./handled.ts";

/** A notice older than this, by the caller's time, is not acted on. */
export const NOTICE_MAX_AGE_MS = 24 * 3_600_000;
/** How far ahead of `now` a notice's time may be before it is refused as impossible. */
export const CLOCK_SKEW_MS = 5 * 60_000;
/** More notices than this and the list is refused whole. */
export const NOTICES_MAX = 50;
const HREF_MAX = 2048;

export const REFUSALS = [
  "malformed-observation",
  "too-many-notices",
  "challenge",
  "unsafe-link",
  "unrelated-notice",
  "reply-notice",
  "malformed-comment-id",
  "unsupported-thread",
  "ambiguous-comment",
  "missing-time",
  "missing-ownership",
  "not-own-post",
  "future-time",
  "stale",
  "older-unread",
  "older-unread-unknown",
  "landing-unsafe",
  "landing-unsupported-thread",
  "wrong-thread",
  "landing-refused",
  "landing-unreadable",
  "comment-not-on-thread",
] as const;
export type Refusal = (typeof REFUSALS)[number];

export interface NotificationProof {
  proof: "facebook-notification-binding";
  ok: boolean;
  /** Present only when ok is false. */
  refused?: Refusal;
  /** What the links and the landed rows show. Counts only. */
  evidence: { notices: number; related: number; unrelated: number; unsafe: number; replies: number; landedStructured: number | null; sameComment: boolean };
  /** The followed notice's, as the caller gave it. "unknown" when not given. */
  unread: "unread" | "read" | "unknown";
  /** From the caller's time, never from the page. "not-assessed" when a refusal came first. */
  freshness: "caller-time-within-window" | "not-assessed";
  /** The caller's assertion, never proven here. */
  ownership: "caller-asserted-own-post" | "not-assessed";
  /** When the comment itself was made is never known here. */
  commentTime: "unverified";
  sent: 0;
  eligibleForPosting: 0;
}

/** Which thread a link is on, canonically, or null when that cannot be said exactly. */
type Thread = string | null;

export type Link =
  | { kind: "unsafe" }
  | { kind: "challenge" }
  | { kind: "unrelated"; thread: Thread }
  | { kind: "reply"; named: string[] }
  | { kind: "malformed"; named: string[] }
  | { kind: "comment"; id: string; thread: Thread };

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Query names that pick a thread (or a photo, video, set or story standing
 * in for one), matched in any letter case. Whatever the shape, any of these
 * beyond exactly the ones the shape names is a competing selector.
 */
const THREAD_PARAMS: ReadonlySet<string> = new Set([
  "story_fbid",
  "id",
  "fbid",
  "v",
  "set",
  "post_id",
  "story_id",
  "multi_permalinks",
  "permalink_id",
  "ft_ent_identifier",
  "album_id",
  "photo_id",
  "video_id",
  "pfbid",
  "owner_id",
  "group_id",
  "substory_index",
]);
/** The two shapes whose thread is in the query: exactly `story_fbid` and `id`, once each. */
const QUERY_THREAD_PATHS: Readonly<Record<string, string>> = { "/permalink.php": "permalink", "/story.php": "story" };
/** `/<page>/posts/<post>`, with at most one trailing slash. */
const POSTS_PATH = /^\/([A-Za-z0-9.]{1,80})\/posts\/([0-9A-Za-z]{1,120})\/?$/;
/** A post: one numeric ID, one spelling, or a pfbid token. */
const isPostToken = (s: string | undefined): s is string => s !== undefined && (isCommentId(s) || /^pfbid0[0-9A-Za-z]{20,110}$/.test(s));

/**
 * The thread a same-origin link is on, as one exact key, or null. Only these
 * shapes are supported, and each names its thread in one place only:
 *   - `/<page>/posts/<post>`: the thread is the path; no thread selector in the query.
 *   - `/permalink.php` or `/story.php`: `story_fbid` (the post) and `id` (its
 *     owner), each exactly once, spelled so, canonical; no other selector.
 * Anything else (another path, a missing, repeated, re-cased, non-canonical
 * or extra selector, a fragment) is null: the thread is not known exactly.
 * Two links are on the same thread only when both keys are non-null and equal.
 */
function threadOf(u: URL): Thread {
  if (u.hash) return null;
  const selectors = [...u.searchParams.keys()].filter((k) => THREAD_PARAMS.has(k.toLowerCase()));
  const shape = Object.hasOwn(QUERY_THREAD_PATHS, u.pathname) ? QUERY_THREAD_PATHS[u.pathname] : undefined;
  if (shape) {
    if (selectors.length !== 2) return null;
    const story = u.searchParams.getAll("story_fbid");
    const owner = u.searchParams.getAll("id");
    if (story.length !== 1 || owner.length !== 1 || !isPostToken(story[0]) || !isCommentId(owner[0])) return null;
    return `${shape}:${story[0]}:${owner[0]}`;
  }
  const m = POSTS_PATH.exec(u.pathname);
  if (!m || !isPostToken(m[2]) || selectors.length) return null;
  return `posts:${m[1]}:${m[2]}`;
}

/**
 * The post a thread key names, as threadOf() keys them: `posts:<page>:<post>`,
 * or `permalink:<post>:<owner>` and `story:<post>:<owner>`. Anything else, null.
 * The post may be a pfbid token, which is not a numeric ID.
 */
export function postOfThread(thread: string): string | null {
  const p = thread.split(":");
  if (p.length !== 3) return null;
  if (p[0] === "posts") return p[2]!;
  return p[0] === "permalink" || p[0] === "story" ? p[1]! : null;
}

/**
 * The post a thread is on, as the replies path keys posts (handled.ts
 * isPostKey), or null. A numeric post is its number, whatever the shape, as
 * postOfThread() gives it. A pfbid post is keyed only in the one shape seen
 * live, `/<owner>/posts/<pfbid>`, with that owner segment bound into the key
 * (opaquePostKey), and only when the segment is a page's or person's own
 * address. A pfbid anywhere else (permalink.php, story.php, another first
 * segment) is null: not yet seen, so not supported.
 */
export function postKeyOfThread(thread: string): string | null {
  const post = postOfThread(thread);
  if (post === null) return null;
  if (isCommentId(post)) return post;
  const p = thread.split(":");
  return p.length === 3 && p[0] === "posts" ? opaquePostKey(p[1]!, post) : null;
}

/** What one link is, read only from its text. Also how lib/facebook-exact-sender.ts tells a tab's thread. */
export function linkOf(href: string): Link {
  if (href.length > HREF_MAX || CONTROL.test(href)) return { kind: "unsafe" };
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return { kind: "unsafe" };
  }
  if (u.protocol !== "https:" || u.origin !== FB_ORIGIN || u.username || u.password) return { kind: "unsafe" };
  const path = u.pathname.toLowerCase();
  if (AUTH_PATHS.some((p) => path === p || path.startsWith(p + "/") || path.startsWith(p + "."))) return { kind: "challenge" };
  const ids = u.searchParams.getAll("comment_id");
  const replies = u.searchParams.getAll("reply_comment_id");
  const named = [...ids, ...replies].map((s) => s.trim());
  if (replies.length) return { kind: "reply", named };
  if (!ids.length) return { kind: "unrelated", thread: threadOf(u) };
  if (ids.length !== 1 || !isCommentId(ids[0])) return { kind: "malformed", named };
  return { kind: "comment", id: ids[0]!, thread: threadOf(u) };
}

interface Notice {
  href: string;
  time?: number;
  unread?: boolean;
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[]) => Object.keys(o).every((k) => allowed.includes(k));
const time = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function readNotice(v: unknown): Notice | null {
  if (!plain(v) || !onlyKeys(v, ["href", "time", "unread"])) return null;
  if (typeof v.href !== "string") return null;
  if (v.time !== undefined && !time(v.time)) return null;
  if (v.unread !== undefined && typeof v.unread !== "boolean") return null;
  return { href: v.href, time: v.time as number | undefined, unread: v.unread as boolean | undefined };
}

/** The proof, from one observation. Never throws; never returns a comment number. */
export function proveNotificationLanding(observation: unknown): NotificationProof {
  const evidence: NotificationProof["evidence"] = { notices: 0, related: 0, unrelated: 0, unsafe: 0, replies: 0, landedStructured: null, sameComment: false };
  const out: NotificationProof = {
    proof: "facebook-notification-binding",
    ok: false,
    evidence,
    unread: "unknown",
    freshness: "not-assessed",
    ownership: "not-assessed",
    commentTime: "unverified",
    sent: 0,
    eligibleForPosting: 0,
  };
  const refuse = (why: Refusal): NotificationProof => ({ ...out, refused: why });

  const o = observation;
  if (!plain(o) || !onlyKeys(o, ["now", "notices", "followed", "ownPost", "landed"])) return refuse("malformed-observation");
  if (!time(o.now) || !Array.isArray(o.notices) || !Number.isSafeInteger(o.followed)) return refuse("malformed-observation");
  if (o.ownPost !== undefined && typeof o.ownPost !== "boolean") return refuse("malformed-observation");
  const landed = o.landed;
  if (!plain(landed) || !onlyKeys(landed, ["href", "answer"]) || typeof landed.href !== "string" || !("answer" in landed)) return refuse("malformed-observation");
  if (o.notices.length === 0) return refuse("malformed-observation");
  if (o.notices.length > NOTICES_MAX) return refuse("too-many-notices");
  const notices: Notice[] = [];
  for (const n of o.notices) {
    const r = readNotice(n);
    if (!r) return refuse("malformed-observation");
    notices.push(r);
  }
  const at = o.followed as number;
  if (at < 0 || at >= notices.length) return refuse("malformed-observation");
  const now = o.now as number;

  // Source evidence: what each link is.
  const links = notices.map((n) => linkOf(n.href));
  evidence.notices = notices.length;
  for (const l of links) {
    if (l.kind === "comment") evidence.related++;
    else if (l.kind === "unrelated") evidence.unrelated++;
    else if (l.kind === "reply") evidence.replies++;
    else if (l.kind === "unsafe") evidence.unsafe++;
  }
  const followed = notices[at]!;
  out.unread = followed.unread === undefined ? "unknown" : followed.unread ? "unread" : "read";

  // A sign-in or checkpoint anywhere stops everything: nothing past one is read.
  const landedLink = linkOf(landed.href);
  const answer = readRoutingAnswer(landed.answer);
  if (links.some((l) => l.kind === "challenge") || landedLink.kind === "challenge" || ("refused" in answer && answer.refused === "auth-or-checkpoint")) {
    return refuse("challenge");
  }

  const f = links[at]!;
  if (f.kind === "unsafe") return refuse("unsafe-link");
  if (f.kind === "unrelated") return refuse("unrelated-notice");
  if (f.kind === "reply") return refuse("reply-notice");
  if (f.kind !== "comment") return refuse("malformed-comment-id");
  if (f.thread === null) return refuse("unsupported-thread");
  const id = f.id;
  const thread = f.thread;

  // No other notice may name the same comment, as itself or as a reply's parent.
  for (const [i, l] of links.entries()) {
    if (i === at) continue;
    const named = l.kind === "comment" ? [l.id] : l.kind === "reply" || l.kind === "malformed" ? l.named : [];
    if (named.some((s) => s.replace(/^0+/, "") === id)) return refuse("ambiguous-comment");
  }

  if (followed.time === undefined) return refuse("missing-time");
  if (o.ownPost === undefined) return refuse("missing-ownership");
  if (o.ownPost === false) return refuse("not-own-post");
  if (followed.time > now + CLOCK_SKEW_MS) return refuse("future-time");
  if (now - followed.time > NOTICE_MAX_AGE_MS) return refuse("stale");

  // Oldest first: a related notice not known to be newer, and not known to be read, holds this one back.
  let unknown = false;
  for (const [i, l] of links.entries()) {
    if (i === at || l.kind !== "comment") continue;
    const n = notices[i]!;
    if (n.time !== undefined && n.time > followed.time) continue;
    if (n.unread === false) continue;
    if (n.time !== undefined && n.unread === true) return refuse("older-unread");
    unknown = true;
  }
  if (unknown) return refuse("older-unread-unknown");
  out.freshness = "caller-time-within-window";
  out.ownership = "caller-asserted-own-post";

  // The landing: this origin, no other comment named in its address, and exactly the notice's own thread.
  if (landedLink.kind === "unsafe") return refuse("landing-unsafe");
  if (landedLink.kind === "reply" || landedLink.kind === "malformed") return refuse("wrong-thread");
  if (landedLink.kind === "comment" && landedLink.id !== id) return refuse("wrong-thread");
  if (landedLink.kind !== "comment" && landedLink.kind !== "unrelated") return refuse("landing-unsupported-thread");
  if (landedLink.thread === null) return refuse("landing-unsupported-thread");
  if (landedLink.thread !== thread) return refuse("wrong-thread");

  if ("refused" in answer) return refuse(answer.refused === "unreadable" ? "landing-unreadable" : "landing-refused");
  evidence.landedStructured = answer.structured;
  if (!answer.ids.includes(id)) return refuse("comment-not-on-thread");
  evidence.sameComment = true;
  return { ...out, ok: true };
}
