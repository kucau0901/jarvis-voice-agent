// The read-only profile-card corroboration (lib/facebook-profile-card.ts), end to end against a synthetic profile view:
// the real browserPeekTab() over a fake Chrome debugging port, whose one reading runs the check's own in-page script in
// a vm against a small stand-in for one made-up page's profile. Then the same through the owner's no-send preflight
// (lib/facebook-replies-runtime.ts), proving it changes no readiness, enable, wake or run. The contracts are test
// stand-ins; the production ones are null. Nothing reaches Facebook, a real browser, a credential or a network; no
// input of any kind is sent.
//
//   node test/facebook-profile-card.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { Script } from "node:vm";
import { importsOf, landsAt } from "./imports.ts";
import { memorySql } from "./sql.ts";
import { El, at, fakeChrome, h, makePage } from "./fb-dom.ts";
import { OWNER } from "../src/worker/lib/context.ts";
import { FB_ORIGIN } from "../src/worker/lib/facebook-targets.ts";
import { claims, enable, readConfig } from "../src/worker/lib/facebook-autoreply.ts";
import { SOURCE_CONTRACTS } from "../src/worker/lib/facebook-source.ts";
import { EXACT_CONTRACTS } from "../src/worker/lib/facebook-exact-sender.ts";
import { OWNER_CONTRACTS } from "../src/worker/lib/facebook-owner-proof.ts";
import { productionReplies, repliesRuntime } from "../src/worker/lib/facebook-replies-runtime.ts";
import {
  CARDS_MAX,
  CARD_BINDINGS,
  POST_CARD_REASONS,
  PROFILE_CARD_CONTRACTS,
  PROFILE_CARD_REASONS,
  numericIdOf,
  profileCardDiagnostic,
  profileCardProof,
  profileCardScript,
  profileView,
  type ProfileCardContracts,
  type ProfileCardDiagnostic,
  type ProfileCardProof,
} from "../src/worker/lib/facebook-profile-card.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown): void {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${got === undefined ? "" : ` ${JSON.stringify(got).slice(0, 500)}`}`);
  }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Made-up numbers and names only.
const PAGE = "100000000001";
const OTHER_ID = "100000000002";
const POST = "200000000001";
const POST2 = "200000000002";
const STRAY = "200000000009";
const COMMENT = "500000000001";
const REPLY = "600000000001";
const TOKEN = `pfbid0${"Ab1".repeat(10)}`;
const OPAQUE = `pfbid:examplepage:${TOKEN}`;
const PROFILE = `${FB_ORIGIN}/profile.php?id=${PAGE}`;
const ME = `${FB_ORIGIN}/profile.php?id=${PAGE}`;
const postUrl = (p: string) => `${FB_ORIGIN}/examplepage/posts/${p}`;
/** The words a live look saw: the known test comment and the reply's badge. Never to be used as evidence. */
const KNOWN_TEXT = "Sedap betul, bila buka?";
const BADGE = "Author";

/** Stand-ins for the contracts, written without a backslash. */
const TEST: ProfileCardContracts = {
  insights: `() => document.querySelectorAll('[data-test="insights"]')`,
  postOwner: `(card) => card.querySelectorAll('[data-test="post-owner"]')[0] || null`,
  account: `() => document.querySelectorAll('[data-test="account"]')[0] || null`,
};

interface CardOpts {
  /** The post the card's own timestamp link names; null for none. */
  post: string | null;
  insights: number;
  /** One insights control inside a nested article instead of the card's own. */
  nestedInsights: boolean;
  /** Further own links of the card. */
  extra: string[];
  /** The comment's own link; its reply's link. */
  commentHref: string;
  replyHref: string;
  /** The post's own link sits inside the comment instead. */
  postLinkInComment: boolean;
  owner: string | null;
  ownerIn: "card" | "comment";
  ownerHidden: boolean;
}

function card(o: Partial<CardOpts> = {}): El {
  const post = o.post === undefined ? POST : o.post;
  const base = postUrl(post ?? POST);
  const L: CardOpts = {
    post,
    insights: 1,
    nestedInsights: false,
    extra: [],
    commentHref: `${base}?comment_id=${COMMENT}&__tn__=R`,
    replyHref: `${base}?comment_id=${COMMENT}&reply_comment_id=${REPLY}`,
    postLinkInComment: false,
    owner: ME,
    ownerIn: "card",
    ownerHidden: false,
    ...o,
  };
  const owner = L.owner === null ? at(h("span", { "data-test": "post-owner" }, "Example Page"), 20, 100, 120, 18) : at(h("a", { "data-test": "post-owner", href: L.owner }, "Example Page"), 20, 100, 120, 18);
  if (L.ownerHidden) owner.style = { display: "none" };
  const stamp = post === null ? null : at(h("a", { href: base }, "3d"), 20, 120, 20, 14);
  const reply = h("div", { role: "article", "aria-label": "Reply by Example Page" }, h("span", {}, BADGE), h("span", {}, "Terima kasih"), at(h("a", { href: L.replyHref }, "1h"), 60, 360, 20, 14));
  const comment = h("div", { role: "article", "aria-label": "Comment by Aminah Zul" }, h("span", {}, KNOWN_TEXT), at(h("a", { href: L.commentHref }, "2h"), 40, 320, 20, 14), reply);
  if (L.ownerIn === "comment") comment.add(owner);
  if (L.postLinkInComment && stamp) comment.add(stamp);
  if (L.nestedInsights) comment.add(at(h("div", { role: "button", "data-test": "insights" }, "See insights"), 40, 340, 80, 18));
  const header = h("div", {});
  if (L.ownerIn === "card") header.add(owner);
  if (stamp && !L.postLinkInComment) header.add(stamp);
  const art = h("div", { role: "article", "aria-label": "Post" }, header, h("span", {}, "Our new menu"));
  for (const x of L.extra) art.add(at(h("a", { href: x }, "link"), 20, 200, 40, 14));
  for (let i = 0; i < L.insights; i++) art.add(at(h("div", { role: "button", "data-test": "insights" }, "See insights"), 20, 260 + i * 20, 80, 18));
  art.add(comment);
  return art;
}

interface PageOpts {
  url: string;
  cards: El[];
  account: string | null;
  accountIn: "banner" | "article" | "none";
  dialog: boolean;
}
function build(o: Partial<PageOpts> = {}) {
  const L: PageOpts = { url: PROFILE, cards: [card()], account: ME, accountIn: "banner", dialog: false, ...o };
  const account = L.account === null ? at(h("span", { "data-test": "account" }, "Example Page"), 1100, 10, 30, 30) : at(h("a", { "data-test": "account", href: L.account }, "Example Page"), 1100, 10, 30, 30);
  const banner = h("div", { role: "banner" });
  const main = h("div", { role: "main" }, ...L.cards);
  if (L.accountIn === "banner") banner.add(account);
  if (L.accountIn === "article") main.add(h("div", { role: "article" }, account));
  const body: El[] = [banner, main];
  if (L.dialog) body.push(at(h("div", { role: "dialog", "aria-modal": "true" }, "Chat"), 0, 0, 1280, 900));
  return makePage(L.url, body);
}

const seen = new Set<string>();
async function prove(o: Partial<PageOpts> = {}, contracts: ProfileCardContracts | null = TEST, chrome: Parameters<typeof fakeChrome>[1] = {}, target: { pageId: string; postIds: string[] } = { pageId: PAGE, postIds: [POST] }) {
  const page = build(o);
  const fc = fakeChrome(page, chrome);
  let made = 0;
  const r: ProfileCardProof = await profileCardProof(() => (made++, fc.deps), target, contracts);
  seen.add(r.reason);
  for (const p of r.posts) seen.add(p.reason);
  return { r, fc, page, made: () => made };
}
const refused = (r: ProfileCardProof, reason: string) => r.outcome === "refused" && r.reason === reason && r.posts.length === 0 && r.evidenceOnly === true;
const onePost = (r: ProfileCardProof, reason: string) => r.outcome === "read" && r.posts.length === 1 && r.posts[0]!.reason === reason && r.posts[0]!.outcome === (reason === "corroborated" ? "corroborated" : "refused");

console.log("production stays disabled");
{
  check("PROFILE_CARD_CONTRACTS is null (as are the source's, the sender's and the owner proof's)", PROFILE_CARD_CONTRACTS === null && Object.values(SOURCE_CONTRACTS).every((v) => v === null) && EXACT_CONTRACTS === null && OWNER_CONTRACTS === null);
  const { r, fc, made } = await prove({}, PROFILE_CARD_CONTRACTS);
  check("with the production contracts: refused (profile-card-unverified), no browser deps even made", refused(r, "profile-card-unverified") && made() === 0 && fc.fetched.length === 0 && fc.dialled() === 0, r);
  for (const [name, c] of [
    ["no insights reading", { postOwner: TEST.postOwner, account: TEST.account }],
    ["no owner reading", { insights: TEST.insights, account: TEST.account }],
    ["a blank account reading", { ...TEST, account: "   " }],
  ] as const) {
    const x = await prove({}, JSON.parse(JSON.stringify(c)) as ProfileCardContracts);
    check(`${name}: refused (profile-card-unverified), no deps made`, refused(x.r, "profile-card-unverified") && x.made() === 0, x.r);
  }
}

console.log("\nthe request is refused before the browser is asked");
{
  for (const [name, t, reason] of [
    ["a page that is not a number", { pageId: "examplepage", postIds: [POST] }, "bad-page-id"],
    ["no posts", { pageId: PAGE, postIds: [] }, "bad-post-id"],
    ["a post that is not a key", { pageId: PAGE, postIds: ["abc"] }, "bad-post-id"],
    ["a bare pfbid token, not a key", { pageId: PAGE, postIds: [TOKEN] }, "bad-post-id"],
    ["a post twice", { pageId: PAGE, postIds: [POST, POST] }, "bad-post-id"],
  ] as const) {
    const { r, made } = await prove({}, TEST, {}, { pageId: t.pageId, postIds: [...t.postIds] });
    check(`${name}: refused (${reason}), no deps made`, refused(r, reason) && made() === 0, r);
  }
}

console.log("\ncorroborated: one exact card, one reading");
{
  const { r, fc } = await prove();
  check("the post's one card, owner = account = page, by number: corroborated", onePost(r, "corroborated") && r.posts[0]!.postId === POST, r);
  check("one reading, and nothing else sent: no input, no domain enabled", same(fc.methods(), ["Runtime.evaluate"]) && fc.inputs().length === 0, fc.methods());
  check("the tab listed twice (before and after), nothing else over http", fc.fetched.length === 2 && fc.fetched.every((f) => f === "GET http://127.0.0.1:9222/json/list"), fc.fetched);
  check("the result is fixed words and the configured key only: no page words, names or other IDs", same(Object.keys(r).sort(), ["evidenceOnly", "outcome", "posts", "reason"]) && !/Sedap|Author|Example|insights|5000|6000/.test(JSON.stringify(r)), r);
  check("it says it is evidence only", r.evidenceOnly === true);
  const vanity = await prove({ url: `${FB_ORIGIN}/examplepage` });
  check("the page's vanity profile view (a precondition only): corroborated", onePost(vanity.r, "corroborated"), vanity.r);
  const opaque = await prove({ url: `${FB_ORIGIN}/examplepage`, cards: [card({ post: TOKEN })] }, TEST, {}, { pageId: PAGE, postIds: [OPAQUE] });
  check("an opaque pfbid post key, its card's link in the one shape seen live: corroborated", onePost(opaque.r, "corroborated"), opaque.r);
  const otherOwner = await prove({ url: `${FB_ORIGIN}/examplepage`, cards: [card({ post: TOKEN })] }, TEST, {}, { pageId: PAGE, postIds: [`pfbid:otherpage:${TOKEN}`] });
  check("the same token under another owner segment: no card (exact key, never loosened)", onePost(otherOwner.r, "no-card"), otherOwner.r);
  const two = await prove({ cards: [card(), card({ post: POST2 })] }, TEST, {}, { pageId: PAGE, postIds: [POST, POST2, STRAY] });
  check("two configured posts with a card each, a third with none: each answered on its own, in order", two.r.outcome === "read" && same(two.r.posts.map((p) => [p.postId, p.reason]), [[POST, "corroborated"], [POST2, "corroborated"], [STRAY, "no-card"]]), two.r);
}

console.log("\nthe tab is not the page's own profile view: refused");
{
  const cases: [string, Partial<PageOpts>, string][] = [
    ["the tab on the post's thread", { url: postUrl(POST) }, "not-profile-view"],
    ["the tab on the notification landing", { url: `${postUrl(POST)}?comment_id=${COMMENT}&notif_id=1700000000&notif_t=feedback_comment&ref=notif` }, "not-profile-view"],
    ["the tab on a reply link", { url: `${postUrl(POST)}?comment_id=${COMMENT}&reply_comment_id=${REPLY}` }, "not-profile-view"],
    ["the tab on a profile with a fragment", { url: `${PROFILE}#x` }, "not-profile-view"],
    ["the tab on home.php", { url: `${FB_ORIGIN}/home.php` }, "not-profile-view"],
    ["the tab on another numbered profile", { url: `${FB_ORIGIN}/profile.php?id=${OTHER_ID}` }, "not-own-profile"],
    ["the tab at a sign-in page", { url: `${FB_ORIGIN}/login/` }, "auth-or-checkpoint"],
    ["a dialog over the page", { dialog: true }, "surface-covered"],
  ];
  for (const [name, o, reason] of cases) {
    const { r, fc } = await prove(o);
    check(`${name}: refused (${reason}), nothing but the reading sent`, refused(r, reason) && fc.inputs().length === 0, r);
  }
  const m = await prove({ url: `https://m.facebook.com/profile.php?id=${PAGE}` });
  check("a tab on another Facebook host: refused, never connected", refused(m.r, "off-origin") && m.fc.dialled() === 0, m.r);
}

console.log("\nthe signed-in account is not the configured page, by number: refused");
{
  const cases: [string, Partial<PageOpts>, string, ProfileCardContracts?][] = [
    ["the account by vanity address, not a number", { account: `${FB_ORIGIN}/examplepage` }, "account-not-numeric"],
    ["the account another number", { account: `${FB_ORIGIN}/profile.php?id=${OTHER_ID}` }, "account-not-page"],
    ["the account with no link", { account: null }, "account-unreadable"],
    ["the account inside an article, not the top bar", { accountIn: "article" }, "account-off-bar"],
    ["no account element", { accountIn: "none" }, "account-unreadable"],
    ["the account answer not an element", {}, "account-unreadable", { ...TEST, account: `() => "Example Page"` }],
  ];
  for (const [name, o, reason, c] of cases) {
    const { r } = await prove(o, c ?? TEST);
    check(`${name}: refused (${reason})`, refused(r, reason), r);
  }
}

console.log("\nmissing or ambiguous exact post binding: refused, per post");
{
  const cases: [string, El[], string][] = [
    ["no card for the post", [card({ post: POST2 })], "no-card"],
    ["two cards for the post", [card(), card()], "many-cards"],
    ["another article (no insights) also links the post", [card(), (() => { const c = card({ insights: 0 }); return c; })()], "many-cards"],
    ["another card's comment links the post", [card(), card({ post: POST2, commentHref: `${postUrl(POST)}?comment_id=${COMMENT}` })], "many-cards"],
    ["the post's card has no insights control", [card({ insights: 0 })], "no-insights"],
    ["the post's card has two insights controls", [card({ insights: 2 })], "card-unbounded"],
    ["the insights control is inside a comment, not the card's own", [card({ insights: 0, nestedInsights: true })], "card-unbounded"],
    ["the card's own links name two posts", [card({ extra: [postUrl(POST2)] })], "card-key-unclear"],
    ["the card's own links name a post in a shape not keyed (pfbid in permalink.php)", [card({ extra: [`${FB_ORIGIN}/permalink.php?story_fbid=${TOKEN}&id=${PAGE}`] })], "card-key-unclear"],
    ["the post's link only inside the comment", [card({ postLinkInComment: true })], "card-key-unclear"],
    ["a comment link in the card on another thread", [card({ commentHref: `${postUrl(POST2)}?comment_id=${COMMENT}` })], "card-mixed"],
    ["a reply link in the card on another thread", [card({ replyHref: `${postUrl(POST2)}?comment_id=${COMMENT}&reply_comment_id=${REPLY}` })], "card-mixed"],
    ["a comment link in the card with no thread", [card({ commentHref: `${FB_ORIGIN}/examplepage?comment_id=${COMMENT}` })], "card-mixed"],
  ];
  for (const [name, cards, reason] of cases) {
    const { r, fc } = await prove({ cards });
    check(`${name}: refused (${reason})`, onePost(r, reason) && fc.inputs().length === 0, r);
  }
  const extraOk = await prove({ cards: [card({ extra: [`${FB_ORIGIN}/hashtag/menu`, "https://example.com/menu", `${FB_ORIGIN}/examplepage`] })] });
  check("the card's links that name no post (a hashtag, off-site, a profile) do not disturb the binding", onePost(extraOk.r, "corroborated"), extraOk.r);
}

console.log("\nthe post's owner is not the configured page, by number: refused");
{
  const cases: [string, Partial<CardOpts>, string, ProfileCardContracts?][] = [
    ["the owner by vanity address", { owner: `${FB_ORIGIN}/examplepage` }, "owner-not-numeric"],
    ["the owner another number", { owner: `${FB_ORIGIN}/profile.php?id=${OTHER_ID}` }, "not-owner"],
    ["the owner with no link", { owner: null }, "owner-unreadable"],
    ["the owner element hidden", { ownerHidden: true }, "owner-unreadable"],
    ["no owner element", {}, "owner-unreadable", { ...TEST, postOwner: "() => null" }],
    ["the owner element inside a comment", { ownerIn: "comment" }, "owner-off-card"],
    ["the owner answer the account element", {}, "owner-off-card", { ...TEST, postOwner: `() => document.querySelectorAll('[data-test="account"]')[0]` }],
  ];
  for (const [name, o, reason, c] of cases) {
    const { r } = await prove({ cards: [card(o)] }, c ?? TEST);
    check(`${name}: refused (${reason})`, onePost(r, reason), r);
  }
}

console.log("\nknown comment text and the reply's badge are never evidence");
{
  const s = profileCardScript(TEST);
  check("the in-page reading reads no words of the page at all (no innerText, textContent, label or value)", !/innerText|textContent|aria-label|\.value\b|nodeValue/.test(s));
  // Everything a look at the live page saw (the known comment, the "Author" badge on the reply, insights), with the card's own post link gone.
  const badgeOnly = await prove({ cards: [card({ postLinkInComment: true })] });
  check("known comment, badge and insights, but no own post link: refused (card-key-unclear)", onePost(badgeOnly.r, "card-key-unclear"), badgeOnly.r);
  const vanityOwner = await prove({ cards: [card({ owner: `${FB_ORIGIN}/examplepage` })] });
  check("known comment, badge and insights, an exact post link, a vanity owner: refused (owner-not-numeric)", onePost(vanityOwner.r, "owner-not-numeric"), vanityOwner.r);
  const noInsights = await prove({ cards: [card({ insights: 0 })] });
  check("known comment, badge, exact post link and owner, but no insights anchor: refused (no-insights)", onePost(noInsights.r, "no-insights"), noInsights.r);
}

console.log("\nthe reading itself: refused when it cannot be trusted");
{
  const swapped = await prove({}, TEST, { laterTab: { id: "B", url: PROFILE } });
  check("another tab in front after the reading: refused (tab-changed)", refused(swapped.r, "tab-changed"), swapped.r);
  const moved = await prove({}, TEST, { tab: { id: "A", url: `${FB_ORIGIN}/examplepage` } });
  check("the page at another address than the tab was listed at: refused (address-changed)", refused(moved.r, "address-changed"), moved.r);
  const throws = await prove({}, { ...TEST, insights: "() => { throw new Error('x'); }" });
  check("a contract that throws: refused (page-error)", refused(throws.r, "page-error"), throws.r);
  const junk = await prove({}, { ...TEST, insights: `() => [1, 2]` });
  check("insights that are not elements: refused (insights-unreadable)", refused(junk.r, "insights-unreadable"), junk.r);
  const many = await prove({ cards: Array.from({ length: CARDS_MAX + 1 }, (_, i) => card({ post: String(300000000000 + i) })) });
  check(`more than ${CARDS_MAX} cards: refused whole (page-too-large), never cut short`, refused(many.r, "page-too-large"), many.r);
  const loading = build();
  loading.readyState = "loading";
  const fc = fakeChrome(loading);
  const lr = await profileCardProof(() => fc.deps, { pageId: PAGE, postIds: [POST] }, TEST);
  seen.add(lr.reason);
  check("a page still loading: refused (page-loading)", refused(lr, "page-loading"), lr);
}

console.log("\nlinks and routes, directly");
{
  check("numericIdOf: profile.php's one canonical id", numericIdOf(`${FB_ORIGIN}/profile.php?id=${PAGE}&sk=about`) === PAGE);
  const no = [`${FB_ORIGIN}/examplepage`, `${FB_ORIGIN}/profile.php?id=0${PAGE}`, `${FB_ORIGIN}/profile.php?id=1&id=2`, `https://m.facebook.com/profile.php?id=${PAGE}`, `${FB_ORIGIN}/profile.php?id=${PAGE}#x`, `http://www.facebook.com/profile.php?id=${PAGE}`, 5];
  check("numericIdOf: anything else, null", no.every((x) => numericIdOf(x) === null), no.map((x) => [x, numericIdOf(x)]));
  check("profileView: profile.php names its id; a vanity names none", same(profileView(PROFILE), { ok: true, id: PAGE }) && same(profileView(`${FB_ORIGIN}/examplepage/`), { ok: true, id: null }));
  check("profileView: a thread or comment address is not one", !profileView(postUrl(POST)).ok && !profileView(`${PROFILE}&comment_id=${COMMENT}`).ok);
  const s = profileCardScript(TEST);
  check("one valid script, written without a backslash", (() => { try { new Script(s); return !s.includes("\\"); } catch { return false; } })());
  check("…that writes nothing, scrolls nothing, presses nothing and dispatches nothing", !/scroll|\.click\(|\.focus\(|dispatchEvent|setAttribute|innerHTML|\.style\.|localStorage|fetch\(|cookie/.test(s));
}

console.log("\nthrough the owner's no-send preflight");
{
  const sql = memorySql();
  enable(sql, OWNER, { pageId: PAGE, postIds: [POST, POST2] }, 1_800_000_000_000);
  const page = build({ cards: [card(), card({ post: POST2, owner: `${FB_ORIGIN}/examplepage` })] });
  const fc = fakeChrome(page);
  let reads = 0;
  let sends = 0;
  let asks = 0;
  const deps = {
    sql,
    clock: () => 1_800_000_060_000,
    handled: async () => new Set<string>(),
    readBrowser: () => (reads++, fc.deps),
    sendBrowser: () => (sends++, fc.deps),
    ask: async () => (asks++, "x"),
    askable: async () => true,
  };
  const prod = productionReplies(deps);
  const before = { missing: prod.missing(), wake: prod.wake(), status: prod.status() };
  const pp = await prod.preflight();
  const ppc = pp.profileCard as ProfileCardProof;
  check("production preflight: the profile card refused (profile-card-unverified)", ppc?.outcome === "refused" && ppc.reason === "profile-card-unverified", pp.profileCard);
  check("…with no browser deps made for it (only the probe's and the listing's)", reads === 2, reads);

  const withCard = repliesRuntime(deps, { source: SOURCE_CONTRACTS, exact: EXACT_CONTRACTS, profileCard: TEST });
  const without = repliesRuntime(deps, { source: SOURCE_CONTRACTS, exact: EXACT_CONTRACTS });
  const p = await withCard.preflight();
  const pc = p.profileCard as ProfileCardProof;
  check("with stand-in contracts: read, each configured post answered on its own", pc?.outcome === "read" && same(pc.posts.map((x) => [x.postId, x.reason]), [[POST, "corroborated"], [POST2, "owner-not-numeric"]]), p.profileCard);
  const q = await without.preflight();
  const strip = (x: Record<string, unknown>) => JSON.stringify({ ...x, profileCard: undefined });
  check("…everything else preflight says is exactly as without it (ready, missing, probe, list, pageMatches)", strip(p) === strip(q) && p.ready === false && q.ready === false, [p, q]);
  check("…readiness unchanged: the same gaps as production", same(withCard.missing(), before.missing) && withCard.status().ready === false, withCard.missing());
  check("…no wake, and a tick is nothing", withCard.wake() === null && before.wake === null && (await withCard.tick()) === null);
  const e = await withCard.enable({ pageId: PAGE, postIds: [POST] });
  check("…enable still refused, a corroborated card counting for nothing", !e.ok && e.status === 409 && same(e.missing, before.missing), e);
  check("…status unchanged by it", same(withCard.status().missing, (before.status as { missing: unknown }).missing) && withCard.status().active === (before.status as { active: unknown }).active);
  check("…the sender never built, the drafter never asked, no claim made, the config untouched", sends === 0 && asks === 0 && claims(sql, OWNER).length === 0 && same(readConfig(sql, OWNER)?.postIds, [POST, POST2]));
  check("…and only readings went to the browser", fc.sent.every((x) => x.method === "Runtime.evaluate") && fc.inputs().length === 0, fc.methods());

  const fresh = repliesRuntime({ ...deps, sql: memorySql() }, { source: SOURCE_CONTRACTS, exact: EXACT_CONTRACTS, profileCard: TEST });
  const n = reads;
  const np = await fresh.preflight();
  check("never configured: no profile card reading at all (profileCard null)", np.profileCard === null && reads === n + 2, np);
  const noBrowser = repliesRuntime({ ...deps, readBrowser: null, sendBrowser: null }, { source: SOURCE_CONTRACTS, exact: EXACT_CONTRACTS, profileCard: TEST });
  const nb = await noBrowser.preflight();
  check("no browser: nothing read, profileCard null", nb.read === false && nb.profileCard === null, nb);
}

console.log("\nthe owner's one-post diagnostic: no saved config, the page and post lookups only");
const diagSeen = new Set<string>();
async function diagnose(o: Partial<PageOpts> = {}, contracts: ProfileCardContracts | null = PROFILE_CARD_CONTRACTS, target: { pageId: unknown; postId: unknown } = { pageId: PAGE, postId: POST }, chrome: Parameters<typeof fakeChrome>[1] = {}, browserless = false) {
  const page = build(o);
  const fc = fakeChrome(page, chrome);
  let made = 0;
  const r: ProfileCardDiagnostic = await profileCardDiagnostic(browserless ? null : () => (made++, fc.deps), target, contracts);
  diagSeen.add(r.reason);
  if (r.binding) diagSeen.add(r.binding);
  if (r.owner) diagSeen.add(r.owner.reason);
  return { r, fc, page, made: () => made };
}
const KEYS = ["noSend", "evidenceOnly", "mode", "outcome", "reason", "postId", "view", "counts", "binding", "owner"];
const dRefused = (r: ProfileCardDiagnostic, reason: string) => r.outcome === "refused" && r.reason === reason && r.view === null && r.counts === null && r.binding === null && r.owner === null && r.noSend === true && r.evidenceOnly === true && same(Object.keys(r), KEYS);
{
  // Structure only: the production contracts (none).
  const { r, fc, page, made } = await diagnose();
  check(
    "production contracts: read anyway, structure only, the exact JSON",
    same(r, { noSend: true, evidenceOnly: true, mode: "structure", outcome: "read", reason: "read", postId: POST, view: "numeric", counts: { cards: 1, holders: 1, ownKeys: 1, otherKeys: 0 }, binding: "bound", owner: { outcome: "refused", reason: "profile-card-unverified" } }),
    r,
  );
  check("…one deps, one reading, nothing but Runtime.evaluate, no input", made() === 1 && same(fc.methods(), ["Runtime.evaluate"]) && fc.inputs().length === 0 && fc.fetched.length === 2, fc.methods());
  check("…the script it ran ran no contract: no account, insights or owner selector", page.scripts.length === 1 && !page.scripts[0]!.includes("data-test") && page.runs.card === 1, page.scripts[0]?.slice(0, 200));
  check("…and no page words, names or other IDs in the answer", !/Sedap|Author|Example|insights|5000|6000|1000000000/.test(JSON.stringify(r)), r);
  const s = profileCardScript(null);
  check("the structure-only script: valid, no backslash, reads no words, writes, presses or dispatches nothing", (() => { try { new Script(s); return !s.includes("\\"); } catch { return false; } })() && !/innerText|textContent|aria-label|\.value\b|nodeValue|scroll|\.click\(|\.focus\(|dispatchEvent|setAttribute|innerHTML|\.style\.|localStorage|fetch\(|cookie/.test(s));

  // The caller's page ID is never who is signed in: structure mode never reads the account and never corroborates.
  for (const [name, o] of [
    ["the signed-in account another number", { account: `${FB_ORIGIN}/profile.php?id=${OTHER_ID}` }],
    ["no account element at all", { accountIn: "none" as const }],
    ["the owner another number", { cards: [card({ owner: `${FB_ORIGIN}/profile.php?id=${OTHER_ID}` })] }],
  ] as const) {
    const x = await diagnose(o);
    check(`${name}: structure read, owner still unverified (never corroborated, never a permission)`, x.r.outcome === "read" && x.r.binding === "bound" && same(x.r.owner, { outcome: "refused", reason: "profile-card-unverified" }), x.r);
  }

  // The request: bounded to one exact key and one numeric page; refused before any deps.
  for (const [name, t, reason] of [
    ["a page that is not a number", { pageId: "examplepage", postId: POST }, "bad-page-id"],
    ["a page given as a profile address", { pageId: PROFILE, postId: POST }, "bad-page-id"],
    ["a list of posts, not one", { pageId: PAGE, postId: [POST] }, "bad-post-id"],
    ["a bare pfbid token", { pageId: PAGE, postId: TOKEN }, "bad-post-id"],
    ["a post's address, not its key", { pageId: PAGE, postId: postUrl(POST) }, "bad-post-id"],
    ["a key with a space", { pageId: PAGE, postId: ` ${POST}` }, "bad-post-id"],
    ["no post", { pageId: PAGE, postId: undefined }, "bad-post-id"],
  ] as const) {
    const x = await diagnose({}, PROFILE_CARD_CONTRACTS, t);
    check(`${name}: refused (${reason}), no deps made, the bad key never echoed`, dRefused(x.r, reason) && x.made() === 0 && (reason === "bad-page-id" ? x.r.postId === POST : x.r.postId === null), x.r);
  }
  const nb = await diagnose({}, PROFILE_CARD_CONTRACTS, undefined, {}, true);
  check("no browser: refused (no-browser)", dRefused(nb.r, "no-browser") && nb.r.postId === POST, nb.r);

  // The tab's route is a precondition, compared with the page ID; never more.
  for (const [name, o, reason, chrome] of [
    ["the tab on the post's thread", { url: postUrl(POST) }, "not-profile-view"],
    ["the tab on another numbered profile", { url: `${FB_ORIGIN}/profile.php?id=${OTHER_ID}` }, "not-own-profile"],
    ["a dialog over the page", { dialog: true }, "surface-covered"],
    ["a sign-in page", { url: `${FB_ORIGIN}/login/` }, "auth-or-checkpoint"],
    ["another tab in front after the reading", {}, "tab-changed", { laterTab: { id: "B", url: PROFILE } }],
  ] as [string, Partial<PageOpts>, string, Parameters<typeof fakeChrome>[1]?][]) {
    const x = await diagnose(o, PROFILE_CARD_CONTRACTS, undefined, chrome ?? {});
    check(`${name}: refused (${reason}), no counts, no input`, dRefused(x.r, reason) && x.fc.inputs().length === 0, x.r);
  }
  const off = await diagnose({ url: `https://m.facebook.com/profile.php?id=${PAGE}` });
  check("a tab on another Facebook host: refused (off-origin), never connected", dRefused(off.r, "off-origin") && off.fc.dialled() === 0, off.r);
  const vanity = await diagnose({ url: `${FB_ORIGIN}/examplepage` });
  check("the vanity profile view: read, view vanity (a precondition only)", vanity.r.outcome === "read" && vanity.r.view === "vanity" && vanity.r.binding === "bound", vanity.r);

  // The structural binding, per kind, with its counts.
  for (const [name, cards, binding, counts, key] of [
    ["no card links the key", [card({ post: POST2 })], "no-card", { cards: 1, holders: 0, ownKeys: null, otherKeys: null }],
    ["two cards link the key", [card(), card()], "many-cards", { cards: 2, holders: 2, ownKeys: null, otherKeys: null }],
    ["the card's own links name two posts", [card({ extra: [postUrl(POST2)] })], "card-key-unclear", { cards: 1, holders: 1, ownKeys: 2, otherKeys: 0 }],
    ["the post's link only inside the comment", [card({ postLinkInComment: true })], "card-key-unclear", { cards: 1, holders: 1, ownKeys: 0, otherKeys: 0 }],
    ["a comment link in the card on another thread", [card({ commentHref: `${postUrl(POST2)}?comment_id=${COMMENT}` })], "card-mixed", { cards: 1, holders: 1, ownKeys: 1, otherKeys: 1 }],
    ["an opaque key, exactly", [card({ post: TOKEN })], "bound", { cards: 1, holders: 1, ownKeys: 1, otherKeys: 0 }, OPAQUE],
    ["the same token under another owner segment", [card({ post: TOKEN })], "no-card", { cards: 1, holders: 0, ownKeys: null, otherKeys: null }, `pfbid:otherpage:${TOKEN}`],
  ] as [string, El[], string, unknown, string?][]) {
    const x = await diagnose({ cards }, PROFILE_CARD_CONTRACTS, { pageId: PAGE, postId: key ?? POST });
    check(`${name}: binding ${binding}, counts as read`, x.r.outcome === "read" && x.r.binding === binding && same(x.r.counts, counts) && x.r.owner?.reason === "profile-card-unverified", x.r);
  }

  // A structure-only answer that carries anything a contract would have read is not trusted.
  for (const [name, got] of [
    ["an account", { account: ME, cards: [] }],
    ["an insights count", { account: null, cards: [{ insights: 1, nested: 0, links: [], comments: [], owner: null }] }],
  ] as const) {
    const page = build();
    page.run = () => JSON.stringify({ v: 1, ok: true, href: PROFILE, got });
    const fc = fakeChrome(page);
    const r = await profileCardDiagnostic(() => fc.deps, { pageId: PAGE, postId: POST }, PROFILE_CARD_CONTRACTS);
    check(`a structure-only answer carrying ${name}: refused (unreadable)`, dRefused(r, "unreadable"), r);
  }

  // With contracts (test stand-ins only): the owner part is the proof's own answer; the account's refusal keeps the structure.
  const own = await diagnose({}, TEST);
  check("stand-in contracts: mode owner, bound, owner corroborated, still evidence only and no-send", own.r.mode === "owner" && own.r.binding === "bound" && same(own.r.owner, { outcome: "corroborated", reason: "corroborated" }) && own.r.noSend === true && own.r.evidenceOnly === true, own.r);
  const other = await diagnose({ account: `${FB_ORIGIN}/profile.php?id=${OTHER_ID}` }, TEST);
  check("…the account another number: read, the structure kept, owner refused (account-not-page)", other.r.outcome === "read" && other.r.binding === "bound" && same(other.r.owner, { outcome: "refused", reason: "account-not-page" }), other.r);
  const vAcc = await diagnose({ account: `${FB_ORIGIN}/examplepage` }, TEST);
  check("…the account by vanity: owner refused (account-not-numeric)", same(vAcc.r.owner, { outcome: "refused", reason: "account-not-numeric" }), vAcc.r);
  const vOwner = await diagnose({ cards: [card({ owner: `${FB_ORIGIN}/examplepage` })] }, TEST);
  check("…the post's owner by vanity: owner refused (owner-not-numeric)", same(vOwner.r.owner, { outcome: "refused", reason: "owner-not-numeric" }), vOwner.r);
  const noIns = await diagnose({ cards: [card({ insights: 0 })] }, TEST);
  check("…no insights anchor: the structure bound, owner refused (no-insights)", noIns.r.binding === "bound" && noIns.r.owner?.reason === "no-insights", noIns.r);

  const listed = new Set<string>([...PROFILE_CARD_REASONS, "no-browser", ...CARD_BINDINGS, ...POST_CARD_REASONS]);
  const unknownDiag = [...diagSeen].filter((x) => !listed.has(x));
  check("every diagnostic word given is a listed one", unknownDiag.length === 0, unknownDiag);
  check("every binding was reached by a test", CARD_BINDINGS.every((b) => diagSeen.has(b)), [...diagSeen]);
}

console.log("\nthe diagnostic through the runtime: never configured, nothing written, nothing else asked");
{
  const sql = memorySql();
  const allTables = () => sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").toArray().map((x) => String(x.name));
  const page = build();
  const fc = fakeChrome(page);
  let reads = 0;
  let sends = 0;
  let asks = 0;
  let askables = 0;
  const deps = {
    sql,
    clock: () => 1_800_000_060_000,
    handled: async () => new Set<string>(),
    readBrowser: () => (reads++, fc.deps),
    sendBrowser: () => (sends++, fc.deps),
    ask: async () => (asks++, "x"),
    askable: async () => (askables++, true),
  };
  const prod = productionReplies(deps);
  const r = await prod.profileCard({ pageId: PAGE, postId: POST });
  check("production: structure read with no saved config", r.mode === "structure" && r.outcome === "read" && r.binding === "bound" && r.owner?.reason === "profile-card-unverified", r);
  check("…one read deps, no send deps, no draft, no model check, no table created (no config, claim or schedule)", reads === 1 && sends === 0 && asks === 0 && askables === 0 && allTables().length === 0, { reads, sends, asks, askables, tables: allTables() });
  check("…nothing but one reading sent to the browser", same(fc.methods(), ["Runtime.evaluate"]) && fc.inputs().length === 0, fc.methods());
  check("…and it is not ready, has no wake, and enable is still refused (409, nothing written)", prod.missing().length > 0 && prod.wake() === null && allTables().length === 0);
  const e = await prod.enable({ pageId: PAGE, postIds: [POST] });
  check("…enable after it: 409, still nothing written", !e.ok && e.status === 409 && allTables().length === 0 && sends === 0, e);

  enable(sql, OWNER, { pageId: PAGE, postIds: [POST2] }, 1_800_000_000_000);
  const cfgBefore = JSON.stringify(readConfig(sql, OWNER));
  const r2 = await prod.profileCard({ pageId: PAGE, postId: POST });
  check("with a saved config for other posts: the request's key is the one read, the config untouched, no claim", r2.postId === POST && r2.binding === "bound" && JSON.stringify(readConfig(sql, OWNER)) === cfgBefore && claims(sql, OWNER).length === 0, r2);
  const bad = await prod.profileCard({ pageId: PAGE, postId: [POST, POST2] } as never);
  check("…a list of keys: refused (bad-post-id), no read", bad.reason === "bad-post-id" && reads === 2, { bad, reads });
  const none = await repliesRuntime({ ...deps, readBrowser: null, sendBrowser: null }, { source: SOURCE_CONTRACTS, exact: EXACT_CONTRACTS }).profileCard({ pageId: PAGE, postId: POST });
  check("no browser: refused (no-browser)", none.reason === "no-browser" && none.outcome === "refused", none);
  const throwing = repliesRuntime({ ...deps, readBrowser: () => { throw new Error("x"); } }, { source: SOURCE_CONTRACTS, exact: EXACT_CONTRACTS });
  const t = await throwing.profileCard({ pageId: PAGE, postId: POST });
  check("a browser that throws: refused (unreadable), every field present", t.reason === "unreadable" && t.outcome === "refused" && same(Object.keys(t), KEYS), t);
}

console.log("\nevery reason given is listed");
{
  const all = new Set<string>([...PROFILE_CARD_REASONS, ...POST_CARD_REASONS]);
  const unknown = [...seen].filter((r) => !all.has(r));
  check("none outside the lists", unknown.length === 0 && seen.size > 25, { unknown, seen: [...seen] });
  const unseenPost = POST_CARD_REASONS.filter((r) => !seen.has(r));
  check("every per-post reason was reached by a test", unseenPost.length === 0, unseenPost);
}

console.log("\noffline: wired to preflight only, reading only, needing no secret");
{
  const root = new URL("../src/", import.meta.url);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(f)).map((f) => f.replaceAll("\\", "/"));
  const text = new Map(files.map((f) => [f, readFileSync(new URL(f, root), "utf8")]));
  const users: string[] = [];
  for (const [f, src] of text) for (const m of importsOf(src)) if (landsAt(f, m.spec) === "worker/lib/facebook-profile-card") users.push(`${f}: ${m.names.join(" ")}`);
  check("its one importer is the runtime wiring, taking the check, the diagnostic, its production contracts and the types", same(users, ["worker/lib/facebook-replies-runtime.ts: profileCardDiagnostic profileCardProof PROFILE_CARD_CONTRACTS ProfileCardContracts ProfileCardDiagnostic"]), users);
  const rt = text.get("worker/lib/facebook-replies-runtime.ts")!;
  check("…which calls it once, inside preflight, and nowhere near enable, missing or the scheduler", (rt.match(/profileCardProof\(/g) ?? []).length === 1 && rt.indexOf("profileCardProof(") > rt.indexOf("async preflight()") && rt.indexOf("profileCardProof(") < rt.indexOf("async enable(input)"));
  const diag = rt.slice(rt.indexOf("async profileCard(input)"), rt.indexOf("async enable(input)"));
  check("…and the diagnostic once, in its own method, which touches no config, claim, sender, drafter or scheduler", (rt.match(/profileCardDiagnostic\(/g) ?? []).length === 1 && diag.includes("profileCardDiagnostic(") && !/readConfig|configView|configured\(|enable\(|claims\(|sender|send\(|scheduler\(|\bd\.ask\b|askable|adapter|sql/.test(diag), diag);
  const self = text.get("worker/lib/facebook-profile-card.ts")!;
  check("its code has no input, navigation, reload, fetch, storage, console or env", !/Input\.|dispatch|insertText|\.press\(|\.hover\(|reload\(|Page\.|Target\.|fetch\(|\bsql\b|localStorage|console\.|\benv\b/.test(self));
  check("…and asks for no credential of any kind", !/cookie|secret|bearer|authorization|api[_-]?key|\btoken\b/i.test(self));
  check("it imports only the browser's read-only peek, the origin and sign-in paths, the ID checks and the link reader", same(importsOf(self).map((m) => [m.spec, m.names]), [
    ["./browser.ts", ["browserPeekTab", "BrowserDeps"]],
    ["./facebook-targets.ts", ["AUTH_PATHS", "FB_ORIGIN"]],
    ["./handled.ts", ["isCommentId", "isPostKey"]],
    ["./facebook-notification-proof.ts", ["linkOf", "postKeyOfThread"]],
  ]), importsOf(self));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
