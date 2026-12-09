// Opaque post keys for a post known only by a pfbid token, in the one address shape seen live
// (`/<owner>/posts/<pfbid>`): the key rules (lib/handled.ts), the thread-to-key reading
// (lib/facebook-notification-proof.ts postKeyOfThread), and the coordinator taking such a key for a post and
// nowhere else (lib/facebook-autoreply.ts). Synthetic tokens, owner segments and numbers only. Nothing reaches
// Facebook, a browser, a model or a network. The source and the sender over such a key are exercised in
// test/facebook-source.test.ts and test/facebook-exact-sender.test.ts.
//
//   node test/facebook-post-key.test.ts
import { memorySql } from "./sql.ts";
import { OWNER } from "../src/worker/lib/context.ts";
import { isCommentId, isOpaquePostKey, isPostKey, opaquePostKey } from "../src/worker/lib/handled.ts";
import { linkOf, postKeyOfThread, postOfThread } from "../src/worker/lib/facebook-notification-proof.ts";
import { FB_ORIGIN } from "../src/worker/lib/facebook-targets.ts";
import { claims, enable, ineligible, readCandidate, readConfig, runOnce, type AutoreplyDeps, type Candidate } from "../src/worker/lib/facebook-autoreply.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown): void {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${got === undefined ? "" : ` ${JSON.stringify(got).slice(0, 400)}`}`);
  }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const PAGE = "100000000001";
const POST = "200000000001";
const FAN = "300000000001";
const A = "500000000001";
const TOKEN = `pfbid0${"Ab1".repeat(10)}`;
const TOKEN2 = `pfbid0${"Ab2".repeat(10)}`;
const KEY = `pfbid:examplepage:${TOKEN}`;

/** The thread a link is on, as linkOf keys it, or null. */
const threadAt = (href: string): string | null => {
  const l = linkOf(href);
  return l.kind === "comment" || l.kind === "unrelated" ? l.thread : null;
};
const keyAt = (href: string): string | null => {
  const t = threadAt(href);
  return t === null ? null : postKeyOfThread(t);
};

console.log("the key: one exact owner segment and one exact pfbid token");
{
  check("built from an owner segment and a token", opaquePostKey("examplepage", TOKEN) === KEY);
  check("read back as an opaque key, and as a post key", isOpaquePostKey(KEY) && isPostKey(KEY));
  check("never a comment, reply, page or author ID", !isCommentId(KEY));
  check("a numeric post is still a post key, and only in its one spelling", isPostKey(POST) && !isPostKey(`0${POST}`) && !isOpaquePostKey(POST));
  check("a numeric owner segment is allowed", isOpaquePostKey(`pfbid:100000000001:${TOKEN}`));
  const not: [string, unknown][] = [
    ["the bare token", TOKEN],
    ["the thread key", `posts:examplepage:${TOKEN}`],
    ["another prefix", `PFBID:examplepage:${TOKEN}`],
    ["an extra part", `${KEY}:x`],
    ["an empty owner", `pfbid::${TOKEN}`],
    ["an owner with a leading dot", `pfbid:.examplepage:${TOKEN}`],
    ["an owner with a trailing dot", `pfbid:examplepage.:${TOKEN}`],
    ["an owner with two dots", `pfbid:example..page:${TOKEN}`],
    ["an owner too long", `pfbid:${"a".repeat(81)}:${TOKEN}`],
    ["an owner with a space", `pfbid:example page:${TOKEN}`],
    ["groups as owner", `pfbid:groups:${TOKEN}`],
    ["Groups re-cased as owner", `pfbid:Groups:${TOKEN}`],
    ["watch as owner", `pfbid:watch:${TOKEN}`],
    ["permalink.php as owner", `pfbid:permalink.php:${TOKEN}`],
    ["any .php as owner", `pfbid:anything.php:${TOKEN}`],
    ["posts as owner", `pfbid:posts:${TOKEN}`],
    ["me as owner", `pfbid:me:${TOKEN}`],
    ["a token too short", `pfbid:examplepage:pfbid0${"a".repeat(19)}`],
    ["a token not pfbid0", `pfbid:examplepage:pfbid1${"a".repeat(30)}`],
    ["a token with an underscore", `pfbid:examplepage:pfbid0${"a".repeat(29)}_`],
    ["a key with an edge space", ` ${KEY}`],
    ["a number, not text", 200000000001],
  ];
  for (const [what, v] of not) check(`not a key: ${what}`, !isOpaquePostKey(v) && !isPostKey(v));
}

console.log("\nthread to key: numeric posts unchanged; a pfbid only in /<owner>/posts/<pfbid>");
{
  const numeric = [
    `${FB_ORIGIN}/examplepage/posts/${POST}`,
    `${FB_ORIGIN}/examplepage/posts/${POST}/?comment_id=${A}`,
    `${FB_ORIGIN}/permalink.php?story_fbid=${POST}&id=${PAGE}`,
    `${FB_ORIGIN}/story.php?story_fbid=${POST}&id=${PAGE}&comment_id=${A}`,
  ];
  for (const href of numeric) {
    const t = threadAt(href)!;
    check(`numeric, as before: ${new URL(href).pathname}`, t !== null && postKeyOfThread(t) === POST && postOfThread(t) === POST, t);
  }
  check("the pfbid thread: its exact key", keyAt(`${FB_ORIGIN}/examplepage/posts/${TOKEN}`) === KEY);
  check("…with a comment named, a trailing slash or a tracking parameter: the same key", [`?comment_id=${A}`, "/", "?__tn__=R"].every((s) => keyAt(`${FB_ORIGIN}/examplepage/posts/${TOKEN}${s}`) === KEY));
  check("another owner segment: another key", keyAt(`${FB_ORIGIN}/otherpage/posts/${TOKEN}`) === `pfbid:otherpage:${TOKEN}`);
  check("the owner re-cased: another key, never the same", keyAt(`${FB_ORIGIN}/ExamplePage/posts/${TOKEN}`) !== KEY);
  check("another token: another key", keyAt(`${FB_ORIGIN}/examplepage/posts/${TOKEN2}`) !== KEY);
  const refused = [
    `${FB_ORIGIN}/groups/posts/${TOKEN}`,
    `${FB_ORIGIN}/watch/posts/${TOKEN}`,
    `${FB_ORIGIN}/permalink.php?story_fbid=${TOKEN}&id=${PAGE}`,
    `${FB_ORIGIN}/story.php?story_fbid=${TOKEN}&id=${PAGE}`,
    `${FB_ORIGIN}/groups/123456789/posts/${TOKEN}`,
    `${FB_ORIGIN}/examplepage/posts/${TOKEN}?story_fbid=${POST}`,
    `${FB_ORIGIN}/examplepage/posts/${TOKEN}#x`,
    `${FB_ORIGIN}/examplepage/photos/${TOKEN}`,
    `https://m.facebook.com/examplepage/posts/${TOKEN}`,
  ];
  for (const href of refused) check(`no key: ${href.replace(TOKEN, "<pfbid>")}`, keyAt(href) === null, keyAt(href));
}

console.log("\nthe coordinator: the key for a post only; every person and comment numeric");
{
  const sql = memorySql();
  const t0 = 1_800_000_000_000;
  check("enable takes the opaque key", enable(sql, OWNER, { pageId: PAGE, postIds: [KEY] }, t0).ok);
  check("…and reads it back exactly", same(readConfig(sql, OWNER)?.postIds, [KEY]));
  check("…beside a numeric post", enable(sql, OWNER, { pageId: PAGE, postIds: [POST, KEY] }, t0).ok && same(readConfig(sql, OWNER)?.postIds, [POST, KEY]));
  for (const [what, posts] of [
    ["the bare token", [TOKEN]],
    ["the thread key", [`posts:examplepage:${TOKEN}`]],
    ["an unrelated first segment", [`pfbid:groups:${TOKEN}`]],
    ["the key twice", [KEY, KEY]],
  ] as [string, unknown[]][]) {
    check(`enable refuses ${what}`, !enable(memorySql(), OWNER, { pageId: PAGE, postIds: posts }, t0).ok);
  }
  check("enable refuses an opaque key as the page", !enable(memorySql(), OWNER, { pageId: KEY, postIds: [KEY] }, t0).ok);

  const good: Candidate = { postId: KEY, postAuthorId: PAGE, commentId: A, parentId: KEY, commentAuthorId: FAN, createdAt: t0 + 1000, observedAt: t0 + 2000, text: "Sedap" };
  check("a candidate on the keyed post, its parent that same key: read", same(readCandidate(good), good));
  const bad: [string, Partial<Candidate>][] = [
    ["its parent another post's key", { parentId: `pfbid:examplepage:${TOKEN2}` }],
    ["its parent the key while the post is numeric", { postId: POST }],
    ["the comment an opaque key", { commentId: KEY }],
    ["the post's owner an opaque key", { postAuthorId: KEY }],
    ["the comment's author an opaque key", { commentAuthorId: KEY }],
    ["the post the bare token", { postId: TOKEN, parentId: TOKEN }],
  ];
  for (const [what, over] of bad) check(`not read: ${what}`, readCandidate({ ...good, ...over }) === null);
  const reply = readCandidate({ ...good, parentId: "400000009999" });
  const cfg = readConfig(sql, OWNER)!;
  check("a numeric parent under the keyed post is read, and is not a top-level comment", reply !== null && ineligible(reply, cfg, t0 + 2000) === "not a top-level comment on the post");
  check("eligible on the listed key, by the page", ineligible(good, cfg, t0 + 2000) === null);
  check("another owner's key: not a listed post", ineligible({ ...good, postId: `pfbid:otherpage:${TOKEN}`, parentId: `pfbid:otherpage:${TOKEN}` }, cfg, t0 + 2000) === "not a listed post");
  check("the owner re-cased: not a listed post", ineligible({ ...good, postId: `pfbid:ExamplePage:${TOKEN}`, parentId: `pfbid:ExamplePage:${TOKEN}` }, cfg, t0 + 2000) === "not a listed post");
  check("another token: not a listed post", ineligible({ ...good, postId: `pfbid:examplepage:${TOKEN2}`, parentId: `pfbid:examplepage:${TOKEN2}` }, cfg, t0 + 2000) === "not a listed post");
  check("the owner evidence another page: not the page's post", ineligible({ ...good, postAuthorId: "100000000002" }, cfg, t0 + 2000) === "not the page's post");
  check("made before it was turned on: refused by time", ineligible({ ...good, createdAt: t0 }, cfg, t0 + 2000) === "made before replies were turned on");
}

console.log("\none run on the keyed post, through fake ports: claimed under the key, the reply number numeric");
{
  const run = async (replyId: unknown, recheckPost?: string) => {
    const sql = memorySql();
    let t = 1_800_000_000_000;
    enable(sql, OWNER, { pageId: PAGE, postIds: [KEY] }, t);
    t += 60_000;
    const item: Candidate = { postId: KEY, postAuthorId: PAGE, commentId: A, parentId: KEY, commentAuthorId: FAN, createdAt: t - 1000, observedAt: t, text: "Sedap" };
    const asked: string[] = [];
    const d: AutoreplyDeps = {
      sql,
      person: OWNER,
      clock: () => t,
      handled: async () => new Set(),
      source: {
        list: async () => ({ ok: true, items: [item] }),
        recheck: async (postId, commentId) => (asked.push(postId), postId === KEY && commentId === A ? { ok: true, item: { ...item, ...(recheckPost ? { postId: recheckPost, parentId: recheckPost } : {}) } } : { ok: false }),
      },
      drafter: { draft: async () => ({ ok: true, text: "Terima kasih!" }) },
      sender: {
        send: async (target, _text, ready) => {
          asked.push(`send:${target.postId}`);
          if (!(await ready([]))) return { outcome: "abandoned", reason: "held-back", replyId: null };
          return { outcome: "verified", reason: "verified", replyId } as never;
        },
      },
    };
    return { r: await runOnce(d), claims: claims(sql, OWNER), asked };
  };
  const ok = await run("600000000001");
  check("verified, with the numeric reply number", same(ok.r, { outcome: "verified", commentId: A, replyId: "600000000001" }), ok.r);
  check("…the claim keyed by the comment, its post the exact key", same(ok.claims.map((c) => [c.commentId, c.postId, c.state]), [[A, KEY, "verified"]]), ok.claims);
  check("…rechecked and sent for the exact key", same(ok.asked, [KEY, `send:${KEY}`]), ok.asked);
  const opaqueReply = await run(KEY);
  check("a sender answering an opaque key as the reply number: unresolved, never verified", opaqueReply.r.outcome === "unresolved", opaqueReply.r);
  const moved = await run("600000000001", `pfbid:otherpage:${TOKEN}`);
  check("a recheck reading the comment under another owner's key: abandoned unsent", moved.r.outcome === "abandoned" && !moved.asked.some((x) => x.startsWith("send:")), moved.r);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
