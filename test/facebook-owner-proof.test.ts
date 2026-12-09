// The read-only ownership proof (lib/facebook-owner-proof.ts), end to end against a synthetic page: the real
// browserPeekTab() over a fake Chrome debugging port, whose one reading runs the proof's own in-page script in a vm
// against a small stand-in for one made-up Facebook post. The contracts are test stand-ins; the production ones are
// null. Nothing reaches Facebook, a real browser, a credential or a network; no input of any kind is sent.
//
//   node test/facebook-owner-proof.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { Script } from "node:vm";
import { importsOf, landsAt } from "./imports.ts";
import { El, at, fakeChrome, h, makePage } from "./fb-dom.ts";
import { COMMENT_TIME_ZONE } from "../src/worker/lib/facebook-comment-time.ts";
import { SOURCE_CONTRACTS } from "../src/worker/lib/facebook-source.ts";
import { EXACT_CONTRACTS } from "../src/worker/lib/facebook-exact-sender.ts";
import { OWNER_CONTRACTS, OWNER_REASONS, identityOf, ownerProof, ownerScript, type OwnerContracts, type OwnerProof } from "../src/worker/lib/facebook-owner-proof.ts";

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
const POST = "200000000001";
const COMMENT = "500000000001";
const OTHER = "500000000002";
const POST_URL = `https://www.facebook.com/examplepage/posts/${POST}`;
const THREAD = `${POST_URL}?comment_id=${COMMENT}`;
const PAGE_HREF = "https://www.facebook.com/examplepage";
const PAGE_NAME = "Example Page";

/** Stand-ins for the contracts, written without a backslash: the element marked for the test, or null. */
const TEST_CONTRACTS: OwnerContracts = {
  postAuthor: `(surface, row, post) => surface.querySelectorAll('[data-test="post-author"]')[0] || null`,
  account: `() => document.querySelectorAll('[data-test="account"]')[0] || null`,
};

interface Who {
  name?: string;
  href?: string | null;
}
interface Layout {
  url: string;
  author: Who;
  account: Who;
  /** Where the post is: on the page, or in one aria-modal dialog; "elsewhere": the comment in the page, an unrelated dialog open. */
  surface: "page" | "dialog" | "two-dialogs" | "elsewhere";
  /** The author element sits here instead of the post's header. */
  authorIn: "post" | "comment" | "banner" | "behind";
  /** The account element sits here instead of the top bar. */
  accountIn: "banner" | "navigation" | "post" | "comment" | "dialog" | "detached";
  authorHidden: boolean;
  /** The comment's only link a reply_comment_id one. */
  replyOnly: boolean;
}

function who(w: Who, mark: string, fallbackName: string): El {
  const name = w.name ?? fallbackName;
  const href = w.href === undefined ? PAGE_HREF : w.href;
  const e = href === null ? h("span", { "data-test": mark }, name) : h("a", { "data-test": mark, href }, name);
  return at(e, 20, 20, 120, 18);
}

function build(o: Partial<Layout> = {}) {
  El.hovered = null;
  const L: Layout = { url: THREAD, author: {}, account: {}, surface: "page", authorIn: "post", accountIn: "banner", authorHidden: false, replyOnly: false, ...o };
  const author = who(L.author, "post-author", PAGE_NAME);
  if (L.authorHidden) author.style = { display: "none" };
  const account = who(L.account, "account", PAGE_NAME);
  const link = at(h("a", { href: L.replyOnly ? `${THREAD}&reply_comment_id=600000000001` : THREAD }, "2h"), 100, 300, 20, 14);
  const row = h("div", { role: "article", "aria-label": "Comment by Aminah Zul" }, h("span", {}, "Sedap betul"), link, h("div", { role: "button" }, "Reply"));
  if (L.authorIn === "comment") row.add(author);
  if (L.accountIn === "comment") row.add(account);
  const other = h("div", { role: "article", "aria-label": "Comment by Ben Lee" }, at(h("a", { href: `${POST_URL}?comment_id=${OTHER}` }, "1h"), 100, 400, 20, 14));
  const header = h("div", {});
  if (L.authorIn === "post") header.add(author);
  if (L.accountIn === "post") header.add(account);
  const post = h("div", { role: "article", "aria-label": "Post" }, header, h("span", {}, "Our new menu"), h("div", {}, row, other));
  const banner = h("div", { role: "banner" });
  const nav = h("div", { role: "navigation" });
  if (L.authorIn === "banner") banner.add(author);
  if (L.accountIn === "banner") banner.add(account);
  if (L.accountIn === "navigation") nav.add(account);
  const modal = (...kids: El[]) => at(h("div", { role: "dialog", "aria-modal": "true" }, ...kids), 0, 0, 1280, 900);
  const behind = h("div", { role: "main" });
  if (L.authorIn === "behind") behind.add(author);
  const body: El[] = [banner, nav, behind];
  if (L.surface === "page") behind.add(post);
  if (L.surface === "dialog") body.push(modal(post));
  if (L.surface === "two-dialogs") body.push(modal(post), modal(h("div", {}, "Chat")));
  if (L.surface === "elsewhere") behind.add(post), body.push(modal(h("div", {}, "Chat")));
  if (L.accountIn === "dialog") {
    const d = body.find((e) => e.getAttribute("role") === "dialog");
    (d ?? behind).add(account);
  }
  const page = makePage(L.url, body);
  if (L.accountIn === "detached") page.other = account;
  return { page, author, account, row };
}
const OTHER_FRAME: OwnerContracts = { ...TEST_CONTRACTS, account: "() => document.other" };

const seen = new Set<string>();
async function prove(o: Partial<Layout> = {}, contracts: OwnerContracts | null = TEST_CONTRACTS, chrome: Parameters<typeof fakeChrome>[1] = {}, target = { postId: POST, commentId: COMMENT }) {
  const b = build(o);
  const fc = fakeChrome(b.page, chrome);
  const r: OwnerProof = await ownerProof(fc.deps, target, contracts);
  seen.add(r.reason);
  return { r, fc, b };
}
const refused = (r: OwnerProof, reason: string) => r.outcome === "refused" && r.reason === reason && r.match === false;

console.log("production stays disabled");
{
  check("OWNER_CONTRACTS is null", OWNER_CONTRACTS === null);
  check("COMMENT_TIME_ZONE, SOURCE_CONTRACTS and EXACT_CONTRACTS are null", COMMENT_TIME_ZONE === null && Object.values(SOURCE_CONTRACTS).every((v) => v === null) && EXACT_CONTRACTS === null);
  const { r, fc } = await prove({}, OWNER_CONTRACTS);
  check("with the production contracts: refused (owner-unverified), the browser never asked", refused(r, "owner-unverified") && fc.fetched.length === 0 && fc.dialled() === 0, r);
  for (const [name, c] of [
    ["a contract with no author reading", { account: TEST_CONTRACTS.account }],
    ["a contract with no account reading", { postAuthor: TEST_CONTRACTS.postAuthor }],
    ["a contract with an empty reading", { postAuthor: "", account: TEST_CONTRACTS.account }],
  ] as const) {
    const x = await prove({}, JSON.parse(JSON.stringify(c)) as OwnerContracts);
    check(`${name}: refused (owner-unverified), the browser never asked`, refused(x.r, "owner-unverified") && x.fc.fetched.length === 0, x.r);
  }
}

console.log("\nthe request is refused before the browser is asked");
{
  for (const [name, t, reason] of [
    ["a post that is not a number", { postId: "abc", commentId: COMMENT }, "bad-post-id"],
    ["a comment that is not a number", { postId: POST, commentId: "x" }, "bad-comment-id"],
    ["a comment that is its post", { postId: POST, commentId: POST }, "bad-comment-id"],
  ] as const) {
    const { r, fc } = await prove({}, TEST_CONTRACTS, {}, { ...t });
    check(`${name}: refused (${reason}), nothing fetched`, refused(r, reason) && fc.fetched.length === 0, r);
  }
}

console.log("\nan opaque post key (pfbid:<owner>:<token>), in the one address shape seen live");
{
  const TOKEN = `pfbid0${"Ab1".repeat(10)}`;
  const KEY = `pfbid:examplepage:${TOKEN}`;
  const url = `https://www.facebook.com/examplepage/posts/${TOKEN}?comment_id=${COMMENT}`;
  const ok = await prove({ url }, TEST_CONTRACTS, {}, { postId: KEY, commentId: COMMENT });
  check("the opaque key of the tab's own post: owner, one reading, no input", ok.r.outcome === "owner" && same(ok.fc.methods(), ["Runtime.evaluate"]), ok.r);
  const raw = await prove({ url }, TEST_CONTRACTS, {}, { postId: TOKEN, commentId: COMMENT });
  check("the bare pfbid token, not a key: refused (bad-post-id), nothing fetched", refused(raw.r, "bad-post-id") && raw.fc.fetched.length === 0, raw.r);
  const other = await prove({ url }, TEST_CONTRACTS, {}, { postId: `pfbid:otherpage:${TOKEN}`, commentId: COMMENT });
  check("the same token under another owner segment: refused (wrong-thread)", refused(other.r, "wrong-thread"), other.r);
  const num = await prove({ url }, TEST_CONTRACTS, {}, { postId: POST, commentId: COMMENT });
  check("a numeric post asked, the tab on an opaque one: refused (wrong-thread)", refused(num.r, "wrong-thread"), num.r);
}

console.log("\nan exact match, read from one surface in one reading");
{
  const { r, fc } = await prove();
  check("the post's author and the signed-in identity: same name, same profile key: owner", r.outcome === "owner" && r.reason === "owner" && r.match === true, r);
  check("one reading, and nothing else sent: no input, no domain enabled", same(fc.methods(), ["Runtime.evaluate"]), fc.methods());
  check("the tab listed twice (before and after), nothing else over http", fc.fetched.length === 2 && fc.fetched.every((f) => f === "GET http://127.0.0.1:9222/json/list"), fc.fetched);
  check("the result carries no name, key or ID", same(Object.keys(r).sort(), ["match", "outcome", "reason"]) && !/Example|examplepage|5000/.test(JSON.stringify(r)));
  const nav = await prove({ accountIn: "navigation" });
  check("the account in the page's navigation: owner", nav.r.outcome === "owner", nav.r);
  const dlg = await prove({ surface: "dialog" });
  check("the post open in a dialog, the account in the top bar: owner", dlg.r.outcome === "owner", dlg.r);
  const id = await prove({ author: { href: "https://www.facebook.com/profile.php?id=100000000001" }, account: { href: "https://www.facebook.com/profile.php?id=100000000001&sk=about" } });
  check("both by profile.php, the same id: owner", id.r.outcome === "owner", id.r);
}

console.log("\nno match: refused");
{
  const cases: [string, Partial<Layout>, string][] = [
    ["names differ, same profile", { account: { name: "Example Page Admin" } }, "not-owner"],
    ["names differ only in case", { account: { name: "example page" } }, "not-owner"],
    ["same name, another profile", { account: { href: "https://www.facebook.com/examplepage2" } }, "not-owner"],
    ["same name, vanity differing only in case", { account: { href: "https://www.facebook.com/ExamplePage" } }, "not-owner"],
    ["two people sharing a name, by profile.php", { author: { name: "Aminah Zul", href: "https://www.facebook.com/profile.php?id=100000000001" }, account: { name: "Aminah Zul", href: "https://www.facebook.com/profile.php?id=100000000002" } }, "not-owner"],
    ["one by profile.php, one by vanity: never guessed to be one", { account: { href: "https://www.facebook.com/profile.php?id=100000000001" } }, "identity-forms-differ"],
  ];
  for (const [name, o, reason] of cases) {
    const { r } = await prove(o);
    check(`${name}: refused (${reason})`, refused(r, reason), r);
  }
}

console.log("\nunreadable or off-surface evidence: refused");
{
  const cases: [string, Partial<Layout>, string, OwnerContracts?][] = [
    ["no author element", {}, "post-author-unreadable", { ...TEST_CONTRACTS, postAuthor: "() => null" }],
    ["the author element not shown", { authorHidden: true }, "post-author-unreadable"],
    ["the author's name over two lines", { author: { name: "Example\nPage" } }, "post-author-unreadable"],
    ["the author's name with an edge space", { author: { name: "Example Page " } }, "post-author-unreadable"],
    ["the author with no profile link", { author: { href: null } }, "post-author-unreadable"],
    ["the author's link off Facebook", { author: { href: "https://example.com/examplepage" } }, "post-author-unreadable"],
    ["the author's link to a group, not a profile", { author: { href: "https://www.facebook.com/groups" } }, "post-author-unreadable"],
    ["the author element inside the comment", { authorIn: "comment" }, "post-author-off-surface", { ...TEST_CONTRACTS, postAuthor: `(surface, row) => row.querySelectorAll('[data-test="post-author"]')[0] || null` }],
    ["the author element in the top bar", { authorIn: "banner" }, "post-author-off-surface", { ...TEST_CONTRACTS, postAuthor: `() => document.querySelectorAll('[data-test="post-author"]')[0] || null` }],
    ["the author element behind the dialog the post is in", { surface: "dialog", authorIn: "behind" }, "post-author-off-surface", { ...TEST_CONTRACTS, postAuthor: `() => document.querySelectorAll('[data-test="post-author"]')[0] || null` }],
    ["no account element", {}, "account-unreadable", { ...TEST_CONTRACTS, account: "() => null" }],
    ["the account answer not an element", {}, "account-unreadable", { ...TEST_CONTRACTS, account: `() => "Example Page"` }],
    ["the account element in no document of this page (another frame)", { accountIn: "detached" }, "account-unreadable", OTHER_FRAME],
    ["the account with no profile link", { account: { href: null } }, "account-unreadable"],
    ["the account element in the post", { accountIn: "post" }, "account-off-surface"],
    ["the account element in the comment", { accountIn: "comment" }, "account-off-surface"],
    ["the account element in the dialog with the post", { surface: "dialog", accountIn: "dialog" }, "account-off-surface"],
    ["the comment not in the dialog that is open", { surface: "elsewhere" }, "comment-off-surface"],
    ["two dialogs open", { surface: "two-dialogs" }, "many-surfaces"],
    ["the comment's only link a reply one", { replyOnly: true }, "no-row"],
    ["the tab on another post", { url: `https://www.facebook.com/examplepage/posts/200000000009?comment_id=${COMMENT}` }, "wrong-thread"],
    ["the tab naming another comment", { url: `${POST_URL}?comment_id=${OTHER}` }, "wrong-comment"],
    ["the tab at a sign-in page", { url: "https://www.facebook.com/login/" }, "auth-or-checkpoint"],
  ];
  for (const [name, o, reason, c] of cases) {
    const { r, fc } = await prove(o, c ?? TEST_CONTRACTS);
    check(`${name}: refused (${reason}), nothing but the reading sent`, refused(r, reason) && fc.methods().every((m) => m === "Runtime.evaluate"), r);
  }
  const both = await prove({ accountIn: "post" }, { postAuthor: TEST_CONTRACTS.postAuthor, account: `() => document.querySelectorAll('[data-test="post-author"]')[0] || null` });
  check("the account answer the very author element: refused (account-off-surface)", refused(both.r, "account-off-surface"), both.r);
  const throws = await prove({}, { ...TEST_CONTRACTS, account: "() => { throw new Error('x'); }" });
  check("a contract that throws: refused (page-error)", refused(throws.r, "page-error"), throws.r);
  const swapped = await prove({}, TEST_CONTRACTS, { laterTab: { id: "B", url: THREAD } });
  check("another tab in front after the reading: refused (tab-changed)", refused(swapped.r, "tab-changed"), swapped.r);
  const m = await prove({ url: `https://m.facebook.com/examplepage/posts/${POST}` });
  check("a tab on another Facebook host: refused, never connected", refused(m.r, "off-origin") && m.fc.dialled() === 0, m.r);
}

console.log("\nidentity keys, directly");
{
  const yes: [string, string][] = [
    ["https://www.facebook.com/examplepage", "vanity:examplepage"],
    ["https://www.facebook.com/examplepage/", "vanity:examplepage"],
    ["https://www.facebook.com/example.page?ref=bookmarks", "vanity:example.page"],
    ["https://www.facebook.com/profile.php?id=100000000001", "id:100000000001"],
  ];
  for (const [href, key] of yes) check(`${href} → ${key}`, identityOf(href) === key, identityOf(href));
  const no = [
    "http://www.facebook.com/examplepage",
    "https://m.facebook.com/examplepage",
    "https://www.facebook.com/examplepage/posts/1",
    "https://www.facebook.com/examplepage#x",
    "https://u:p@www.facebook.com/examplepage",
    "https://www.facebook.com/profile.php",
    "https://www.facebook.com/profile.php?id=1&id=2",
    "https://www.facebook.com/profile.php?id=0100000000001",
    "https://www.facebook.com/groups",
    "https://www.facebook.com/home.php",
    "https://www.facebook.com/login",
    "https://www.facebook.com/..",
    "not a link",
  ];
  check("anything else: no key", no.every((x) => identityOf(x) === null), no.map((x) => [x, identityOf(x)]));
}

console.log("\nthe in-page reading");
{
  const s = ownerScript(POST, COMMENT, TEST_CONTRACTS);
  check("one valid script, written without a backslash", (() => { try { new Script(s); return !s.includes("\\"); } catch { return false; } })());
  check("…that writes nothing, scrolls nothing, presses nothing and dispatches nothing", !/scroll|\.click\(|\.focus\(|dispatchEvent|setAttribute|innerHTML|\.style\.|localStorage|fetch\(/.test(s));
}

console.log("\nevery reason given is one of OWNER_REASONS");
{
  const unknown = [...seen].filter((r) => !(OWNER_REASONS as readonly string[]).includes(r));
  check("none outside the list", unknown.length === 0 && seen.size > 15, { unknown, seen: [...seen] });
}

console.log("\noffline: wired to nothing, reading only");
{
  const root = new URL("../src/", import.meta.url);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(f)).map((f) => f.replaceAll("\\", "/"));
  const users: string[] = [];
  for (const f of files) for (const m of importsOf(readFileSync(new URL(f, root), "utf8"))) if (landsAt(f, m.spec) === "worker/lib/facebook-owner-proof") users.push(f);
  check("nothing in src imports the owner proof (no route, tool, routine, job or alarm)", users.length === 0, users);
  const self = readFileSync(new URL("worker/lib/facebook-owner-proof.ts", root), "utf8");
  check("its code has no input, navigation, reload, fetch, storage or console", !/Input\.|dispatch|insertText|\.press\(|\.hover\(|reload\(|Page\.|Target\.|fetch\(|\bsql\b|localStorage|console\./.test(self));
  check("it imports only the browser's read-only peek, the origin, the ID check and the hover proof's shared reading", same(importsOf(self).map((m) => [m.spec, m.names]), [
    ["./browser.ts", ["browserPeekTab", "BrowserDeps"]],
    ["./facebook-targets.ts", ["FB_ORIGIN"]],
    ["./handled.ts", ["isCommentId", "isPostKey"]],
    ["./facebook-hover-proof.ts", ["PROOF_PAGE_REASONS", "oneLine", "onThread", "proofFrame", "readProofAnswer"]],
  ]), importsOf(self));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
