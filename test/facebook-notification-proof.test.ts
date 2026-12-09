// The no-send notification proof (src/worker/lib/facebook-notification-proof.ts), against synthetic
// observations only: synthetic comment numbers, links in the shapes the handled-ledger tests already use,
// and landed answers in exactly ROUTING_SCRIPT's shape. Nothing reaches Facebook, a browser or a network.
//
//   node test/facebook-notification-proof.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { CLOCK_SKEW_MS, NOTICE_MAX_AGE_MS, NOTICES_MAX, proveNotificationLanding, type NotificationProof } from "../src/worker/lib/facebook-notification-proof.ts";
import { FB_ORIGIN } from "../src/worker/lib/facebook-targets.ts";
import { importsOf, landsAt } from "./imports.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown): void {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 400) : "");
  }
}

// Synthetic numbers: never a real comment's.
const A = "10000000000000001";
const B = "10000000000000002";
const C = "10000000000000003";
const STORY = "111222333";
const OTHER_STORY = "999888777";
const OWNER_ID = "222333444";
const OTHER_OWNER = "555666777";
const PFBID = `pfbid0${"Ab1".repeat(10)}`;
const NOW = 1_800_000_000_000;
const MIN = 60_000;

const POST = `${FB_ORIGIN}/somepage/posts/111222333`;
const OTHER_POST = `${FB_ORIGIN}/somepage/posts/444555666`;
const at = (id: string, base = POST) => `${base}?comment_id=${id}`;
const routing = (ids: string[]) => JSON.stringify({ v: 1, ok: true, candidates: ids.length, structured: ids.length, rejected: {}, ids });
const pageRefused = (reason: string) => JSON.stringify({ v: 1, ok: false, reason });

type Obs = { now: number; notices: Record<string, unknown>[]; followed: number; ownPost?: boolean; landed: { href: string; answer: unknown } };
function base(): Obs {
  return {
    now: NOW,
    notices: [{ href: at(A), time: NOW - 5 * MIN }],
    followed: 0,
    ownPost: true,
    landed: { href: POST, answer: routing([B, A]) },
  };
}
const run = (f: (o: Obs) => void): NotificationProof => {
  const o = base();
  f(o);
  return proveNotificationLanding(o);
};
const refusedAs = (name: string, why: string, p: NotificationProof) =>
  check(`${name} → ${why}`, p.ok === false && p.refused === why && p.eligibleForPosting === 0 && p.sent === 0, p);

console.log("bound");
{
  const p = proveNotificationLanding(base());
  check("one related notice, landed on its own path, its comment a structured row: bound", p.ok && p.refused === undefined && p.evidence.sameComment, p);
  check("evidence is counts only", JSON.stringify(p.evidence) === JSON.stringify({ notices: 1, related: 1, unrelated: 0, unsafe: 0, replies: 0, landedStructured: 2, sameComment: true }), p.evidence);
  check("freshness and ownership are labelled as the caller's, apart from evidence", p.freshness === "caller-time-within-window" && p.ownership === "caller-asserted-own-post", p);
  check("comment time is never claimed", p.commentTime === "unverified");
  check("never eligible, never sent", p.eligibleForPosting === 0 && p.sent === 0);
  check("unread not given → unknown, not read", p.unread === "unknown", p.unread);
  const text = JSON.stringify(p);
  check("no comment number, link or path in the answer", ![A, B, "somepage", "111222333", "www.", "https:"].some((s) => text.includes(s)), text);

  const l = run((o) => (o.landed.href = at(A)));
  check("landed address naming the same comment: bound", l.ok, l);
  const perma = proveNotificationLanding({
    ...base(),
    notices: [{ href: `${FB_ORIGIN}/permalink.php?story_fbid=${STORY}&id=${OWNER_ID}&comment_id=${A}&notif_t=x`, time: NOW - MIN }],
    landed: { href: `${FB_ORIGIN}/permalink.php?story_fbid=${STORY}&id=${OWNER_ID}`, answer: routing([A]) },
  });
  check("permalink.php shape, same story_fbid and id; params that pick no thread are not read: bound", perma.ok, perma);
}

console.log("the thread is exact: same path, the query decides");
{
  // Followed notice and landing, both by href; the answer always shows the comment as a structured row.
  const bind = (notice: string, landed: string) =>
    proveNotificationLanding({ ...base(), notices: [{ href: notice, time: NOW - MIN }], landed: { href: landed, answer: routing([A]) } });
  const P = `${FB_ORIGIN}/permalink.php`;
  const S = `${FB_ORIGIN}/story.php`;
  const N = `${P}?story_fbid=${STORY}&id=${OWNER_ID}&comment_id=${A}`;

  check("same story_fbid and id, in the other order: bound", bind(N, `${P}?id=${OWNER_ID}&story_fbid=${STORY}`).ok);
  check("story.php, same story_fbid and id: bound", bind(`${S}?story_fbid=${STORY}&id=${OWNER_ID}&comment_id=${A}`, `${S}?story_fbid=${STORY}&id=${OWNER_ID}`).ok);
  check("a pfbid story: bound to itself", bind(`${P}?story_fbid=${PFBID}&id=${OWNER_ID}&comment_id=${A}`, `${P}?story_fbid=${PFBID}&id=${OWNER_ID}`).ok);
  check("a posts path with a trailing slash on one side: bound", bind(at(A), `${POST}/`).ok);

  refusedAs("same path, a different story_fbid", "wrong-thread", bind(N, `${P}?story_fbid=${OTHER_STORY}&id=${OWNER_ID}`));
  refusedAs("same path, same story_fbid, a different owner id", "wrong-thread", bind(N, `${P}?story_fbid=${STORY}&id=${OTHER_OWNER}`));
  refusedAs("same path, both different", "wrong-thread", bind(N, `${P}?story_fbid=${OTHER_STORY}&id=${OTHER_OWNER}`));
  refusedAs("same pfbid on another owner", "wrong-thread", bind(`${P}?story_fbid=${PFBID}&id=${OWNER_ID}&comment_id=${A}`, `${P}?story_fbid=${PFBID}&id=${OTHER_OWNER}`));
  refusedAs("permalink.php against story.php, same params", "wrong-thread", bind(N, `${S}?story_fbid=${STORY}&id=${OWNER_ID}`));
  refusedAs("landed naming the comment, on another story", "wrong-thread", bind(N, `${P}?story_fbid=${OTHER_STORY}&id=${OWNER_ID}&comment_id=${A}`));

  for (const [what, href] of [
    ["no query at all", P],
    ["story_fbid missing", `${P}?id=${OWNER_ID}`],
    ["owner id missing", `${P}?story_fbid=${STORY}`],
    ["story_fbid twice, the same", `${P}?story_fbid=${STORY}&story_fbid=${STORY}&id=${OWNER_ID}`],
    ["story_fbid twice, competing", `${P}?story_fbid=${STORY}&story_fbid=${OTHER_STORY}&id=${OWNER_ID}`],
    ["owner id twice", `${P}?story_fbid=${STORY}&id=${OWNER_ID}&id=${OTHER_OWNER}`],
    ["story_fbid in another case", `${P}?Story_FBID=${STORY}&id=${OWNER_ID}`],
    ["a competing selector beside them (fbid)", `${P}?story_fbid=${STORY}&id=${OWNER_ID}&fbid=${OTHER_STORY}`],
    ["a competing selector beside them (multi_permalinks)", `${P}?story_fbid=${STORY}&id=${OWNER_ID}&multi_permalinks=${OTHER_STORY}`],
    ["story_fbid with a leading zero", `${P}?story_fbid=0${STORY}&id=${OWNER_ID}`],
    ["story_fbid empty", `${P}?story_fbid=&id=${OWNER_ID}`],
    ["story_fbid not numeric", `${P}?story_fbid=abc&id=${OWNER_ID}`],
    ["the path in another case", `${FB_ORIGIN}/Permalink.php?story_fbid=${STORY}&id=${OWNER_ID}`],
    ["a fragment", `${P}?story_fbid=${STORY}&id=${OWNER_ID}#x`],
    ["a posts path with a story_fbid in the query", `${POST}?story_fbid=${OTHER_STORY}`],
    ["a posts path with an id in the query", `${POST}?id=${OTHER_OWNER}`],
    ["a posts path, encoded", `${FB_ORIGIN}/somepage/posts%2F111222333`],
    ["photo.php", `${FB_ORIGIN}/photo.php?fbid=${STORY}`],
    ["/photo/", `${FB_ORIGIN}/photo/?fbid=${STORY}`],
    ["/watch/", `${FB_ORIGIN}/watch/?v=${STORY}`],
    ["a group permalink", `${FB_ORIGIN}/groups/${OWNER_ID}/permalink/${STORY}`],
    ["the page itself", `${FB_ORIGIN}/somepage`],
  ] as const) {
    refusedAs(`landed (followed: a supported permalink): ${what}`, "landing-unsupported-thread", bind(N, href));
    const sep = href.includes("?") ? "&" : "?";
    const hash = href.indexOf("#");
    const notice = hash < 0 ? `${href}${sep}comment_id=${A}` : `${href.slice(0, hash)}${sep}comment_id=${A}${href.slice(hash)}`;
    refusedAs(`followed notice: ${what}`, "unsupported-thread", bind(notice, `${P}?story_fbid=${STORY}&id=${OWNER_ID}`));
  }
  const both = bind(`${P}?id=${OWNER_ID}&comment_id=${A}`, `${P}?id=${OWNER_ID}`);
  refusedAs("story_fbid missing on both sides alike: never equal by absence", "unsupported-thread", both);
  check("…and nothing of the thread is in the answer", ![STORY, OWNER_ID, OTHER_STORY, "permalink"].some((s) => JSON.stringify(bind(N, `${P}?story_fbid=${OTHER_STORY}&id=${OWNER_ID}`)).includes(s)));
}

console.log("unread is the caller's word, or unknown");
{
  check("unread: true → unread", run((o) => (o.notices[0]!.unread = true)).unread === "unread");
  check("unread: false → read", run((o) => (o.notices[0]!.unread = false)).unread === "read");
  const r = run((o) => delete o.ownPost);
  check("unknown even on a refusal", r.unread === "unknown" && r.refused === "missing-ownership", r);
}

console.log("ambiguity");
{
  refusedAs("two notices naming the same comment", "ambiguous-comment", run((o) => o.notices.push({ href: at(A, OTHER_POST), time: NOW - 9 * MIN, unread: false })));
  refusedAs("another notice naming it as a reply's parent", "ambiguous-comment", run((o) => o.notices.push({ href: `${POST}?comment_id=${A}&reply_comment_id=${C}`, time: NOW - 9 * MIN })));
  refusedAs("another notice naming it with a leading zero", "ambiguous-comment", run((o) => o.notices.push({ href: `${POST}?comment_id=0${A}`, time: NOW - 9 * MIN })));
  refusedAs("followed notice with two comment_ids", "malformed-comment-id", run((o) => (o.notices[0]!.href = `${POST}?comment_id=${A}&comment_id=${B}`)));
  refusedAs("followed notice with a non-numeric comment_id", "malformed-comment-id", run((o) => (o.notices[0]!.href = `${POST}?comment_id=Y29tbWVudDoxMjM0NQ`)));
  refusedAs("followed notice with a leading-zero comment_id", "malformed-comment-id", run((o) => (o.notices[0]!.href = `${POST}?comment_id=0${A}`)));
  refusedAs("followed notice is a reply's", "reply-notice", run((o) => (o.notices[0]!.href = `${POST}?comment_id=${A}&reply_comment_id=${B}`)));
}

console.log("same origin, wrong thread");
{
  refusedAs("landed on another post", "wrong-thread", run((o) => (o.landed.href = OTHER_POST)));
  refusedAs("landed on another post that also shows the comment", "wrong-thread", run((o) => (o.landed.href = at(A, OTHER_POST))));
  refusedAs("landed address naming another comment", "wrong-thread", run((o) => (o.landed.href = at(B))));
  refusedAs("landed address naming a reply", "wrong-thread", run((o) => (o.landed.href = `${POST}?comment_id=${A}&reply_comment_id=${B}`)));
  refusedAs("right thread, comment not a structured row there", "comment-not-on-thread", run((o) => (o.landed.answer = routing([B, C]))));
  refusedAs("right thread, no structured rows", "comment-not-on-thread", run((o) => (o.landed.answer = routing([]))));
}

console.log("unsafe links");
for (const [name, href] of [
  ["http", `http://www.facebook.com/somepage/posts/1?comment_id=${A}`],
  ["m. host", `https://m.facebook.com/somepage/posts/1?comment_id=${A}`],
  ["bare host", `https://facebook.com/somepage/posts/1?comment_id=${A}`],
  ["look-alike host", `https://www.facebook.com.evil.example/kedai/posts/77?comment_id=${A}`],
  ["userinfo", `https://www.facebook.com@evil.example.net/x?comment_id=${A}`],
  ["credentials on the origin", `https://u:p@www.facebook.com/x?comment_id=${A}`],
  ["other port", `https://www.facebook.com:8443/x?comment_id=${A}`],
  ["control character", `${POST}?comment_id=12345\n67890`],
  ["relative", `/somepage/posts/1?comment_id=${A}`],
  ["javascript:", `javascript:alert(1)//?comment_id=${A}`],
  ["too long", `${POST}?comment_id=${A}&x=${"a".repeat(2100)}`],
] as const) {
  refusedAs(`followed notice: ${name}`, "unsafe-link", run((o) => (o.notices[0]!.href = href)));
}
refusedAs("landed off origin", "landing-unsafe", run((o) => (o.landed.href = `https://m.facebook.com/somepage/posts/111222333`)));
{
  const p = run((o) => o.notices.push({ href: `https://l.facebook.com/l.php?u=x`, time: NOW - 9 * MIN, unread: true }));
  check("an unsafe notice not followed is counted, not read, and does not stop the proof", p.ok && p.evidence.unsafe === 1, p);
}

console.log("older unread");
{
  refusedAs("an older related notice, unread", "older-unread", run((o) => o.notices.push({ href: at(B), time: NOW - 9 * MIN, unread: true })));
  refusedAs("an older related notice, unread not known", "older-unread-unknown", run((o) => o.notices.push({ href: at(B), time: NOW - 9 * MIN })));
  refusedAs("a related notice with no time: order not known", "older-unread-unknown", run((o) => o.notices.push({ href: at(B), unread: true })));
  refusedAs("a related notice at the same time, unread", "older-unread", run((o) => o.notices.push({ href: at(B), time: NOW - 5 * MIN, unread: true })));
  check("an older related notice, read: bound", run((o) => o.notices.push({ href: at(B), time: NOW - 9 * MIN, unread: false })).ok);
  check("a newer related notice, unread: bound", run((o) => o.notices.push({ href: at(B), time: NOW - MIN, unread: true })).ok);
  check("an older unrelated notice, unread: bound", run((o) => o.notices.push({ href: `${FB_ORIGIN}/events/1`, time: NOW - 9 * MIN, unread: true })).ok);
}

console.log("missing time and ownership");
{
  refusedAs("no time on the followed notice", "missing-time", run((o) => delete o.notices[0]!.time));
  refusedAs("no ownership given", "missing-ownership", run((o) => delete o.ownPost));
  refusedAs("ownership denied", "not-own-post", run((o) => (o.ownPost = false)));
  const both = run((o) => {
    delete o.notices[0]!.time;
    delete o.ownPost;
  });
  check("both missing: time first, every time", both.refused === "missing-time" && both.freshness === "not-assessed" && both.ownership === "not-assessed", both);
  refusedAs("time past the window", "stale", run((o) => (o.notices[0]!.time = NOW - NOTICE_MAX_AGE_MS - 1)));
  check("time at the window's edge: bound", run((o) => (o.notices[0]!.time = NOW - NOTICE_MAX_AGE_MS)).ok);
  refusedAs("time ahead of the clock", "future-time", run((o) => (o.notices[0]!.time = NOW + CLOCK_SKEW_MS + 1)));
}

console.log("unrelated notices");
{
  refusedAs("followed notice names no comment", "unrelated-notice", run((o) => (o.notices[0]!.href = `${FB_ORIGIN}/events/1`)));
  refusedAs("followed notice: a comment number only in the fragment", "unrelated-notice", run((o) => (o.notices[0]!.href = `${POST}#comment_id=${A}`)));
  const p = run((o) => o.notices.push({ href: `${FB_ORIGIN}/groups/1`, time: NOW - MIN }, { href: `${FB_ORIGIN}/somepage`, unread: true }));
  check("unrelated notices beside it are counted only", p.ok && p.evidence.unrelated === 2 && p.evidence.related === 1, p);
}

console.log("challenge");
{
  refusedAs("landed on a checkpoint", "challenge", run((o) => (o.landed.href = `${FB_ORIGIN}/checkpoint/1`)));
  refusedAs("landed on login", "challenge", run((o) => (o.landed.href = `${FB_ORIGIN}/login/?next=x`)));
  refusedAs("the landed page said sign-in or checkpoint", "challenge", run((o) => (o.landed.answer = pageRefused("auth-or-checkpoint"))));
  refusedAs("any notice pointing at a checkpoint", "challenge", run((o) => o.notices.push({ href: `${FB_ORIGIN}/checkpoint/?x=1`, unread: false })));
  refusedAs("challenge outranks every other doubt", "challenge", run((o) => {
    delete o.notices[0]!.time;
    delete o.ownPost;
    o.landed.href = `${FB_ORIGIN}/two_step_verification/two_factor`;
  }));
}

console.log("landed answer");
{
  refusedAs("a page refusal (still loading)", "landing-refused", run((o) => (o.landed.answer = pageRefused("page-loading"))));
  refusedAs("a browser's reason passed off as the page's", "landing-unreadable", run((o) => (o.landed.answer = pageRefused("no-tab"))));
  refusedAs("not ROUTING_SCRIPT's shape", "landing-unreadable", run((o) => (o.landed.answer = JSON.stringify({ v: 1, ok: true, ids: [A] }))));
  refusedAs("not a string", "landing-unreadable", run((o) => (o.landed.answer = { ids: [A] })));
  refusedAs("counts that do not add up", "landing-unreadable", run((o) => (o.landed.answer = JSON.stringify({ v: 1, ok: true, candidates: 1, structured: 2, rejected: {}, ids: [A, B] }))));
}

console.log("malformed observations, deterministically");
{
  refusedAs("not an object", "malformed-observation", proveNotificationLanding(null));
  refusedAs("an array", "malformed-observation", proveNotificationLanding([base()]));
  refusedAs("an extra top-level field", "malformed-observation", proveNotificationLanding({ ...base(), confirmed: true }));
  refusedAs("a notice field this file does not know (a label)", "malformed-observation", run((o) => (o.notices[0]!.label = "x")));
  refusedAs("unread not a boolean", "malformed-observation", run((o) => (o.notices[0]!.unread = "yes")));
  refusedAs("time not an integer", "malformed-observation", run((o) => (o.notices[0]!.time = "5 minutes ago")));
  refusedAs("followed out of range", "malformed-observation", run((o) => (o.followed = 1)));
  refusedAs("followed not an integer", "malformed-observation", run((o) => (o.followed = 0.5)));
  refusedAs("no notices", "malformed-observation", run((o) => (o.notices = [])));
  refusedAs("ownPost not a boolean", "malformed-observation", proveNotificationLanding({ ...base(), ownPost: "yes" }));
  refusedAs("landed with no answer", "malformed-observation", proveNotificationLanding({ ...base(), landed: { href: POST } }));
  refusedAs("too many notices", "too-many-notices", run((o) => (o.notices = Array.from({ length: NOTICES_MAX + 1 }, (_, i) => ({ href: `${FB_ORIGIN}/events/${i + 1}` })))));
  const o = base();
  const before = JSON.stringify(o);
  const one = JSON.stringify(proveNotificationLanding(o));
  const two = JSON.stringify(proveNotificationLanding(o));
  check("the same observation, the same answer", one === two);
  check("the observation is not written to", JSON.stringify(o) === before);
}

console.log("standalone");
{
  const root = new URL("../src/", import.meta.url);
  const CARD = "worker/lib/facebook-profile-card.ts";
  const OBSERVE = "worker/lib/facebook-observe.ts";
  const users =(readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /\.(ts|tsx|mjs|js)$/.test(f))
    // The exact one-shot sender, the read-only source and the read-only hover proof read a tab's thread with linkOf(); their own tests check what uses them.
    .filter((f) => !["worker/lib/facebook-notification-proof.ts", "worker/lib/facebook-exact-sender.ts", "worker/lib/facebook-source.ts", "worker/lib/facebook-hover-proof.ts"].includes(f.replaceAll("\\", "/")))
    // The read-only profile card reads links with linkOf() and postKeyOfThread() too: checked by its actual imports just below, not by a word.
    .filter((f) => f.replaceAll("\\", "/") !== CARD)
    // So does the one-shot no-send observation the alarm runs: checked by its actual imports just below.
    .filter((f) => f.replaceAll("\\", "/") !== OBSERVE)
    .filter((f) => readFileSync(new URL(f, root), "utf8").includes("facebook-notification-proof"));
  check("no route, tool, routine, job or alarm imports the proof", users.length === 0, users);
  const observe = readFileSync(new URL(OBSERVE, root), "utf8");
  const fromObserve = importsOf(observe)
    .filter((m) => landsAt(OBSERVE, m.spec) === "worker/lib/facebook-notification-proof")
    .map((m) => `${m.form}: ${m.names.join(" ")}`);
  check("the observation takes only the pure link readers from it, in one plain import, and never names the landing proof", fromObserve.length === 1 && fromObserve[0] === "import: linkOf postKeyOfThread" && !/\bproveNotificationLanding\b|\bNotificationProof\b/.test(observe), fromObserve);
  const card = readFileSync(new URL(CARD, root), "utf8");
  const fromCard = importsOf(card)
    .filter((m) => landsAt(CARD, m.spec) === "worker/lib/facebook-notification-proof")
    .map((m) => `${m.form}: ${m.names.join(" ")}`);
  check("the profile card takes only the pure link readers from it, in one plain import", fromCard.length === 1 && fromCard[0] === "import: linkOf postKeyOfThread", fromCard);
  check("…and never names the landing proof", !/\bproveNotificationLanding\b|\bNotificationProof\b/.test(card));
  const self = readFileSync(new URL("worker/lib/facebook-notification-proof.ts", root), "utf8");
  check("it asks no browser and reaches no network", !/browserPeek|fetch\(|WebSocket|Runtime\.|Page\.|Input\./.test(self));
  check("it imports only the targets diagnostic and the handled ledger", [...self.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).join() === "./facebook-targets.ts,./handled.ts");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
