// The read-only hover proof (lib/facebook-hover-proof.ts) and its transport (browserHoverTab, lib/browser.ts), end to
// end against a synthetic page: the real browserHoverTab() over a fake Chrome debugging port, whose readings run the
// proof's own in-page scripts in a vm against a small stand-in for one made-up Facebook thread. Nothing reaches
// Facebook, a real browser, a credential or a network; nothing is clicked, typed or sent.
//
//   node test/facebook-hover-proof.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { Script } from "node:vm";
import { importsOf, landsAt } from "./imports.ts";
import { El, at, fakeChrome, h, makePage, mid } from "./fb-dom.ts";
import { browserHoverTab } from "../src/worker/lib/browser.ts";
import { COMMENT_TIME_ZONE } from "../src/worker/lib/facebook-comment-time.ts";
import { SOURCE_CONTRACTS } from "../src/worker/lib/facebook-source.ts";
import { EXACT_CONTRACTS } from "../src/worker/lib/facebook-exact-sender.ts";
import { HOVER_REASONS, HOVER_WAIT_MS, POLL_MS, TOOLTIP_GAP_PX, hoverAfterScript, hoverBeforeScript, hoverProof, type HoverProof } from "../src/worker/lib/facebook-hover-proof.ts";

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

// Made-up numbers and words only.
const POST = "200000000001";
const COMMENT = "500000000001";
const OTHER = "500000000002";
const POST_URL = `https://www.facebook.com/examplepage/posts/${POST}`;
const THREAD = `${POST_URL}?comment_id=${COMMENT}`;
const TIP_WORDS = "Tuesday 8 December 2026 at 14:05";

interface Built {
  page: ReturnType<typeof makePage>;
  link: El;
  row: El;
  layer: El;
  /** A tooltip, shown above the link (10 px gap) unless placed otherwise. */
  tip: (o?: { id?: string; words?: string; top?: number }) => El;
}

/** One thread: the comment's row with its one canonical timestamp link, another comment, and a layer for tooltips. */
function thread(o: { url?: string; href?: string; extraLink?: boolean; describedby?: string } = {}): Built {
  El.hovered = null;
  const link = at(h("a", { href: o.href ?? THREAD, ...(o.describedby ? { "aria-describedby": o.describedby } : {}) }, "2h"), 100, 300, 20, 14);
  const row = h("div", { role: "article", "aria-label": "Comment by Aminah Zul" }, h("span", {}, "Sedap betul"), link, h("div", { role: "button" }, "Reply"));
  if (o.extraLink) row.add(at(h("a", { href: THREAD }, "Edited"), 200, 300, 30, 14));
  const otherLink = at(h("a", { href: `${POST_URL}?comment_id=${OTHER}` }, "1h"), 100, 400, 20, 14);
  const other = h("div", { role: "article", "aria-label": "Comment by Ben Lee" }, otherLink, h("div", { role: "button" }, "Reply"));
  const layer = h("div", {});
  const page = makePage(o.url ?? THREAD, [h("div", {}, row, other), layer]);
  const tip = (t: { id?: string; words?: string; top?: number } = {}) => {
    const e = at(h("div", { role: "tooltip", ...(t.id ? { id: t.id } : {}) }, t.words ?? TIP_WORDS), 60, t.top ?? 266, 220, 24);
    layer.add(e);
    return e;
  };
  return { page, link, row, layer, tip };
}

/** A page that shows a tooltip for the link once it is hovered (or as `show` says), and the fake Chrome over it. */
function rig(o: Parameters<typeof thread>[0] & { show?: (b: Built, x: number, y: number) => void; structured?: string[] } = {}, chrome: Parameters<typeof fakeChrome>[1] = {}) {
  const b = thread(o);
  const show = o.show ?? ((bb: Built) => (El.hovered && bb.link.contains(El.hovered) ? void bb.tip() : undefined));
  const fc = fakeChrome(b.page, { structured: o.structured ?? [COMMENT, OTHER], onHover: (x, y) => show(b, x, y), ...chrome });
  return { b, fc };
}

const seen = new Set<string>();
async function prove(fc: ReturnType<typeof fakeChrome>, target = { postId: POST, commentId: COMMENT }): Promise<HoverProof> {
  const r = await hoverProof(fc.deps, target);
  seen.add(r.reason);
  return r;
}
const is = (r: HoverProof, outcome: string, step: string, reason: string) => r.outcome === outcome && r.step === step && r.reason === reason;
/** Every input sent is a pointer move with no button: never a press, release, wheel, key or typing. */
const onlyMoves = (fc: ReturnType<typeof fakeChrome>) => fc.inputs().every((s) => s.method === "Input.dispatchMouseEvent" && s.params.type === "mouseMoved" && s.params.button === "none" && s.params.buttons === 0);
const FORBIDDEN = /mousePressed|mouseReleased|mouseWheel|insertText|dispatchKeyEvent|Page\.reload|Page\.navigate|Target\.|DOM\.|Emulation\./;

console.log("production stays disabled");
{
  check("COMMENT_TIME_ZONE is null", COMMENT_TIME_ZONE === null);
  check("SOURCE_CONTRACTS are all null", Object.values(SOURCE_CONTRACTS).every((v) => v === null), SOURCE_CONTRACTS);
  check("EXACT_CONTRACTS is null", EXACT_CONTRACTS === null);
}

console.log("\nthe request is refused before the browser is asked");
{
  for (const [name, t, reason] of [
    ["a post that is not a number", { postId: "abc", commentId: COMMENT }, "bad-post-id"],
    ["a comment that is not a number", { postId: POST, commentId: "x" }, "bad-comment-id"],
    ["a comment that is its post", { postId: POST, commentId: POST }, "bad-comment-id"],
  ] as const) {
    const { fc } = rig();
    const r = await prove(fc, t);
    check(`${name}: refused (${reason}), nothing fetched`, is(r, "refused", "request", reason) && fc.fetched.length === 0 && r.hovers === 0, r);
  }
}

console.log("\nproved: one tooltip, after one hover, bound to the canonical link");
{
  const { b, fc } = rig();
  const r = await prove(fc);
  check("proved (bound), one hover", is(r, "proved", "receipt", "bound") && r.hovers === 1, r);
  const moves = fc.inputs();
  check("exactly one input: one mouseMoved at the link's middle, no button", moves.length === 1 && onlyMoves(fc) && moves[0]!.params.x === mid(b.link).x && moves[0]!.params.y === mid(b.link).y, moves);
  check("no press, release, key, typing, reload, navigation or DOM call; only Page.enable, readings and the one move", !fc.methods().some((m) => FORBIDDEN.test(m) || m === "Page.handleJavaScriptDialog") && fc.methods().every((m) => ["Page.enable", "Runtime.evaluate", "Input.dispatchMouseEvent"].includes(m)), fc.methods());
  check("the tab listed twice (connect, receipt), nothing else over http", same(fc.fetched, ["GET http://127.0.0.1:9222/json/list", "GET http://127.0.0.1:9222/json/list"]), fc.fetched);
  check("the before reading taken before the move, the after reading after it", fc.methods().indexOf("Input.dispatchMouseEvent") > 0 && (b.page.runs.before ?? 0) === 1 && (b.page.runs.after ?? 0) >= 1);
  check("hung up at the end", fc.closed() === 1);
  check("the result carries no words, names or IDs", same(Object.keys(r).sort(), ["hovers", "outcome", "reason", "step"]) && !JSON.stringify(r).includes(TIP_WORDS) && !JSON.stringify(r).includes(COMMENT));

  const late = rig({ show: () => undefined }, {});
  late.fc.c.beforeRun = (mark, n) => (mark === "after" && n === 3 ? void late.b.tip() : undefined);
  const rl = await prove(late.fc);
  check("a tooltip that shows on the third reading after: waited for, proved, still one hover", is(rl, "proved", "receipt", "bound") && late.fc.inputs().length === 1, rl);

  const named = rig({ describedby: "tip-1", show: (bb) => void bb.tip({ id: "tip-1" }) });
  const rn = await prove(named.fc);
  check("the link's aria-describedby naming the tooltip: proved", is(rn, "proved", "receipt", "bound"), rn);

  const stale = rig();
  stale.b.tip({ top: 100 }).style = { display: "none" };
  const rst = await prove(stale.fc);
  check("a tooltip left hidden before the hover is not counted: proved on the one shown after", is(rst, "proved", "receipt", "bound"), rst);
  const twoLater = rig();
  twoLater.b.tip({ top: 100 }).style = { display: "none" };
  twoLater.fc.c.onHover = () => {
    for (const k of twoLater.b.layer.kids) if (k instanceof El) k.style = {};
    twoLater.b.tip();
  };
  const r2 = await prove(twoLater.fc);
  check("…but a hidden one that shows again beside the new one: refused (many-tooltips)", is(r2, "refused", "after", "many-tooltips"), r2);
}

console.log("\nan opaque post key (pfbid:<owner>:<token>), in the one address shape seen live");
{
  const TOKEN = `pfbid0${"Ab1".repeat(10)}`;
  const KEY = `pfbid:examplepage:${TOKEN}`;
  const OPAQUE_URL = `https://www.facebook.com/examplepage/posts/${TOKEN}?comment_id=${COMMENT}`;
  const ok = rig({ url: OPAQUE_URL, href: OPAQUE_URL });
  const r = await prove(ok.fc, { postId: KEY, commentId: COMMENT });
  check("the opaque key of the tab's own post: proved, one hover", is(r, "proved", "receipt", "bound") && r.hovers === 1, r);
  const raw = rig({ url: OPAQUE_URL, href: OPAQUE_URL });
  const rr = await prove(raw.fc, { postId: TOKEN, commentId: COMMENT });
  check("the bare pfbid token, not a key: refused before the browser", is(rr, "refused", "request", "bad-post-id") && raw.fc.fetched.length === 0, rr);
  const other = rig({ url: OPAQUE_URL, href: OPAQUE_URL });
  const ro = await prove(other.fc, { postId: `pfbid:otherpage:${TOKEN}`, commentId: COMMENT });
  check("the same token under another owner segment: wrong-thread, no input", is(ro, "refused", "before", "wrong-thread") && other.fc.inputs().length === 0, ro);
  const num = rig({ url: OPAQUE_URL, href: OPAQUE_URL });
  const rn = await prove(num.fc, { postId: POST, commentId: COMMENT });
  check("a numeric post asked, the tab on an opaque one: wrong-thread, no input", is(rn, "refused", "before", "wrong-thread") && num.fc.inputs().length === 0, rn);
  const perma = `https://www.facebook.com/permalink.php?story_fbid=${TOKEN}&id=100000000001&comment_id=${COMMENT}`;
  const rp = rig({ url: perma, href: perma });
  const rpp = await prove(rp.fc, { postId: KEY, commentId: COMMENT });
  check("a pfbid on permalink.php (not a shape seen live): not matched, no input", rpp.outcome === "refused" && rp.fc.inputs().length === 0, rpp);
}

console.log("\nrefused before the hover: no input at all");
{
  const cases: [string, ReturnType<typeof rig>, string, string][] = [
    ["a tooltip already showing", (() => { const x = rig(); x.b.tip(); return x; })(), "before", "tooltip-before"],
    ["the comment not one of the structured rows", rig({ structured: [OTHER] }), "row", "not-structured"],
    ["the row's only link a reply_comment_id one", rig({ href: `${THREAD}&reply_comment_id=600000000001` }), "before", "no-row"],
    ["two canonical links in the row", rig({ extraLink: true }), "before", "link-unclear"],
    ["the tab on another post", rig({ url: `https://www.facebook.com/examplepage/posts/200000000009?comment_id=${COMMENT}` }), "before", "wrong-thread"],
    ["the tab naming another comment", rig({ url: `${POST_URL}?comment_id=${OTHER}` }), "before", "wrong-comment"],
    ["the tab at a reply", rig({ url: `${THREAD}&reply_comment_id=600000000001` }), "before", "wrong-comment"],
    ["the tab on a thread not known exactly", rig({ url: "https://www.facebook.com/watch/?v=123456789" }), "before", "unsupported-thread"],
    ["the tab at a sign-in page", rig({ url: "https://www.facebook.com/login/?next=x" }), "before", "auth-or-checkpoint"],
  ];
  for (const [name, { fc }, step, reason] of cases) {
    const r = await prove(fc);
    check(`${name}: refused (${reason}), no input`, is(r, "refused", step, reason) && fc.inputs().length === 0 && r.hovers === 0, { r, m: fc.methods() });
  }
  const covered = rig();
  covered.b.layer.add(at(h("div", {}), 90, 290, 60, 40));
  const rc = await prove(covered.fc);
  check("the link drawn over by something else: refused (link-covered), no input", is(rc, "refused", "before", "link-covered") && covered.fc.inputs().length === 0, rc);
  const below = rig();
  below.b.link.rect = { left: 100, top: 2000, width: 20, height: 14 };
  const rb = await prove(below.fc);
  check("the link out of view (never scrolled to): refused (link-offscreen), no input", is(rb, "refused", "before", "link-offscreen") && below.fc.inputs().length === 0, rb);
  const hidden = rig();
  hidden.b.link.style = { display: "none" };
  const rh = await prove(hidden.fc);
  check("the link not shown: refused (link-unusable), no input", is(rh, "refused", "before", "link-unusable") && hidden.fc.inputs().length === 0, rh);
  const loading = rig();
  loading.b.page.readyState = "loading";
  const rld = await prove(loading.fc);
  check("the page still loading: refused (page-loading), no input", is(rld, "refused", "before", "page-loading") && loading.fc.inputs().length === 0, rld);
  const framed = rig();
  framed.b.page.framed = true;
  const rf = await prove(framed.fc);
  check("not the top frame: refused (not-top-frame), no input", is(rf, "refused", "before", "not-top-frame") && framed.fc.inputs().length === 0, rf);
  const m = rig({ url: `https://m.facebook.com/examplepage/posts/${POST}` });
  const rm = await prove(m.fc);
  check("a tab on another Facebook host: refused at the tab, never connected", is(rm, "refused", "tab", "off-origin") && m.fc.dialled() === 0, rm);
  const s = rig({}, { tab: { id: "A", url: THREAD, socket: "ws://203.0.113.9:9222/devtools/page/A" } });
  const rs = await prove(s.fc);
  check("a tab listed at another machine's debugger: refused, never connected", is(rs, "refused", "tab", "browser-unreachable") && s.fc.dialled() === 0, rs);
}

console.log("\nrefused after the one hover: never hovered again");
{
  const cases: [string, ReturnType<typeof rig>, string, string][] = [
    ["no tooltip ever", rig({ show: () => undefined }), "after", "no-tooltip"],
    ["two tooltips", rig({ show: (bb) => (bb.tip(), void bb.tip({ top: 330 })) }), "after", "many-tooltips"],
    ["one tooltip far from the link", rig({ show: (bb) => void bb.tip({ top: 300 - 24 - TOOLTIP_GAP_PX - 5 }) }), "after", "tooltip-far"],
    ["aria-describedby naming another element", rig({ describedby: "someone-else", show: (bb) => void bb.tip({ id: "tip-1" }) }), "after", "tooltip-not-described"],
    ["aria-describedby on the link, the tooltip with no id", rig({ describedby: "tip-1", show: (bb) => void bb.tip() }), "after", "tooltip-not-described"],
    ["tooltip words over two lines", rig({ show: (bb) => void bb.tip({ words: "Tuesday\n8 December" }) }), "after", "tooltip-unreadable"],
    ["tooltip words too long", rig({ show: (bb) => void bb.tip({ words: "x".repeat(65) }) }), "after", "tooltip-unreadable"],
    ["an empty tooltip", rig({ show: (bb) => void bb.tip({ words: "" }) }), "after", "tooltip-unreadable"],
    ["the pointer landing elsewhere (link not :hover)", rig({ show: () => void (El.hovered = null) }), "after", "not-hovered"],
    ["the link moved after the hover", rig({ show: (bb) => (bb.tip(), void (bb.link.rect = { left: 100, top: 320, width: 20, height: 14 })) }), "after", "link-moved"],
    ["the link covered after the hover", rig({ show: (bb) => (bb.tip(), void bb.layer.add(at(h("div", {}), 90, 290, 60, 40))) }), "after", "link-covered"],
    ["the row gone after the hover", rig({ show: (bb) => void bb.row.remove() }), "after", "no-row"],
  ];
  for (const [name, { fc }, step, reason] of cases) {
    const r = await prove(fc);
    check(`${name}: refused (${reason}), exactly one move`, is(r, "refused", step, reason) && r.hovers === 1 && fc.inputs().length === 1 && onlyMoves(fc), { r, m: fc.methods() });
  }
  const nav = rig({ show: (bb) => (bb.tip(), void (bb.page.url = `https://www.facebook.com/examplepage/posts/200000000009?comment_id=${COMMENT}`)) });
  const rn = await prove(nav.fc);
  check("the page navigated after the hover: refused (address-changed), one move", is(rn, "refused", "after", "address-changed") && nav.fc.inputs().length === 1, rn);
  const nav2 = rig({ show: (bb) => (bb.tip(), void (bb.page.url = `${THREAD}&x=1`)) });
  const rn2 = await prove(nav2.fc);
  check("…even on the same thread at another address: refused (address-changed)", is(rn2, "refused", "after", "address-changed"), rn2);
  const swapped = rig({}, { laterTab: { id: "B", url: THREAD } });
  const rsw = await prove(swapped.fc);
  check("another tab in front at the receipt: refused (tab-changed)", is(rsw, "refused", "receipt", "tab-changed") && swapped.fc.inputs().length === 1, rsw);
  const moved = rig({}, { laterTab: { id: "A", url: `${THREAD}&x=1` } });
  const rmv = await prove(moved.fc);
  check("the same tab listed at another address at the receipt: refused (tab-changed)", is(rmv, "refused", "receipt", "tab-changed"), rmv);

  const box = rig({}, { boxOn: (m, p) => m === "Input.dispatchMouseEvent" && p.type === "mouseMoved" });
  const rbx = await prove(box.fc);
  const dismissed = box.fc.sent.filter((s) => s.method === "Page.handleJavaScriptDialog");
  check("a message box on the hover: dismissed, never accepted, refused (hover-failed), nothing more sent", is(rbx, "refused", "hover", "hover-failed") && dismissed.length === 1 && dismissed[0]!.params.accept === false && box.fc.inputs().length === 1, { rbx, dismissed });
  const lost = rig({}, { dropOn: (m) => m === "Input.dispatchMouseEvent" });
  const rlo = await prove(lost.fc);
  check("the hover's answer lost: refused (hover-failed), counted as sent, never repeated", is(rlo, "refused", "hover", "hover-failed") && rlo.hovers === 1 && lost.fc.inputs().length === 1, rlo);
}

console.log("\nbrowserHoverTab itself");
{
  const { fc } = rig();
  const got = await browserHoverTab(fc.deps, "https://www.facebook.com");
  check("it connects to the front tab and enables only Page", "tab" in got && same(fc.methods(), ["Page.enable"]), fc.methods());
  if ("tab" in got) {
    check("it offers exactly these: no press, key, typing, reload or navigation", same(Object.keys(got.tab).sort(), ["broken", "close", "evaluate", "front", "hover", "same"]), Object.keys(got.tab));
    check("…and the tab it was listed as", same(got.tab.front, { id: "A", url: THREAD }));
    let threw = false;
    try {
      await got.tab.hover(-1, 5);
    } catch {
      threw = true;
    }
    check("a hover off the page is refused unsent", threw && fc.inputs().length === 0);
    await got.tab.hover(10, 20);
    check("one hover: one mouseMoved, no button, nothing else", same(fc.inputs().map((s) => s.params), [{ type: "mouseMoved", x: 10, y: 20, button: "none", buttons: 0 }]), fc.inputs());
    check("same(): the same tab at the same address", (await got.tab.same()) === true);
    got.tab.close();
    let after = false;
    try {
      await got.tab.hover(10, 20);
    } catch {
      after = true;
    }
    check("closed: nothing more is sent", after && fc.inputs().length === 1 && got.tab.broken() === "closed");
  }
  const stopped = rig();
  const ac = new AbortController();
  ac.abort();
  const s = await browserHoverTab({ ...stopped.fc.deps, signal: ac.signal }, "https://www.facebook.com");
  check("told to stop before it began: nothing asked at all", "refused" in s && stopped.fc.fetched.length === 0);
}

console.log("\nthe in-page readings");
{
  const scripts = [hoverBeforeScript(COMMENT), hoverAfterScript(COMMENT, 110, 307)];
  check("each is one valid script, written without a backslash", scripts.every((x) => { try { new Script(x); return !x.includes("\\"); } catch { return false; } }));
  check("…that writes nothing, scrolls nothing, presses nothing and dispatches nothing", scripts.every((x) => !/scroll|\.click\(|\.focus\(|dispatchEvent|setAttribute|innerHTML|\.value\s*=|\.style\.|localStorage|fetch\(/.test(x)));
  check(`the wait is ${HOVER_WAIT_MS} ms in ${POLL_MS} ms readings, the gap ${TOOLTIP_GAP_PX} px`, HOVER_WAIT_MS === 2000 && POLL_MS === 250 && TOOLTIP_GAP_PX === 48);
}

console.log("\nevery reason given is one of HOVER_REASONS");
{
  const unknown = [...seen].filter((r) => !(HOVER_REASONS as readonly string[]).includes(r));
  check("none outside the list", unknown.length === 0 && seen.size > 20, { unknown, seen: [...seen] });
}

console.log("\noffline: wired to nothing, and its transport can only move the pointer");
{
  const root = new URL("../src/", import.meta.url);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(f)).map((f) => f.replaceAll("\\", "/"));
  const text = new Map(files.map((f) => [f, readFileSync(new URL(f, root), "utf8")]));
  const users: string[] = [];
  const hoverUsers: string[] = [];
  for (const [f, src] of text) {
    for (const m of importsOf(src)) {
      const to = landsAt(f, m.spec);
      if (to === "worker/lib/facebook-hover-proof") users.push(f);
      if (to === "worker/lib/browser" && m.names.includes("browserHoverTab")) hoverUsers.push(f);
    }
  }
  check("only the owner proof imports the hover proof (no route, tool, routine, job or alarm)", same(users, ["worker/lib/facebook-owner-proof.ts"]), users);
  check("only the hover proof takes browserHoverTab", same(hoverUsers, ["worker/lib/facebook-hover-proof.ts"]), hoverUsers);
  const self = text.get("worker/lib/facebook-hover-proof.ts")!;
  check("the proof's code has no press, typing, key, reload, navigation, fetch, storage or console", !/mousePressed|mouseReleased|\.press\(|insertText|dispatchKeyEvent|reload\(|Page\.navigate|fetch\(|\bsql\b|localStorage|console\./.test(self));
  check("it imports only the browser's hover tab, the targets reading, the link reader and the ID check", same(importsOf(self).map((m) => [m.spec, m.names]), [
    ["./handled.ts", ["isCommentId", "isPostKey"]],
    ["./browser.ts", ["browserHoverTab", "BrowserDeps", "HoverTab"]],
    ["./facebook-targets.ts", ["AUTH_PATHS", "FB_ORIGIN", "ROUTING_SCRIPT", "readRoutingAnswer"]],
    ["./facebook-notification-proof.ts", ["linkOf", "postKeyOfThread"]],
  ]), importsOf(self));
  const br = text.get("worker/lib/browser.ts")!;
  const part = br.slice(br.indexOf("export async function browserHoverTab"), br.indexOf("async function frontLink"));
  check("browserHoverTab sends one kind of input only, mouseMoved with no button", part.length > 300 && (part.match(/Input\./g) ?? []).length === 1 && /type: "mouseMoved"/.test(part) && !/mousePressed|mouseReleased|insertText|dispatchKeyEvent|Page\.reload|Page\.navigate|Target\.|accept: true|json\/new/.test(part), part.length);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
