// The exact Facebook sender (lib/facebook-exact-sender.ts), end to end against a synthetic page: the real
// browserExact() over a fake Chrome debugging port that plays one made-up Facebook thread. First the sender alone,
// with a stand-in for the coordinator's last gate; then the whole call path, the real scheduler
// (lib/facebook-replies.ts) over the real coordinator (lib/facebook-autoreply.ts) and its one claim in a real SQLite
// in memory, with the real sender over the same synthetic page; only the listing, the draft and the clock are fakes.
// The reply box and Send control reading is the sender's own code, and is also run as it is, in a vm, against a
// small stand-in page built the way the normal Facebook page was seen to be. The author and replies contracts are
// test stand-ins. Nothing reaches Facebook, a real browser, a model or a network.
//
//   node test/facebook-exact-sender.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { Script } from "node:vm";
import { memorySql } from "./sql.ts";
import { importsOf, landsAt } from "./imports.ts";
import { OWNER } from "../src/worker/lib/context.ts";
import { browserExact, type BrowserDeps } from "../src/worker/lib/browser.ts";
import { ROUTING_SCRIPT } from "../src/worker/lib/facebook-targets.ts";
import { DRAFT_MAX, FRESH_MS, claims, disable, enable, settleByOwner, type SendPort } from "../src/worker/lib/facebook-autoreply.ts";
import { EVERY_MS, FacebookReplies, type FacebookAdapter, type RunRecord } from "../src/worker/lib/facebook-replies.ts";
import {
  EXACT_CONTRACTS,
  EXACT_REASONS,
  SUBMIT_LABELS,
  exactComposerScript,
  exactSender,
  prefixOf,
  readReplies,
  type ExactContracts,
  type ExactResult,
} from "../src/worker/lib/facebook-exact-sender.ts";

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
const PAGE_ID = "100000000001";
const POST = "200000000001";
const COMMENT = "500000000001";
const OTHER = "500000000002";
const POST_URL = `https://www.facebook.com/examplepage/posts/${POST}`;
const THREAD = `${POST_URL}?comment_id=${COMMENT}`;
const OTHER_THREAD = `${POST_URL}?comment_id=${OTHER}`;
const DRAFT = "Thanks for asking! We open at nine.";
const AUTHOR = "Aminah Zul";
const NBSP = " ";
const PAGE_KEY = "page:100000000001";
const FAN_KEY = "user:300000000001";
const T0 = 1_800_000_000_000;
const REPLY_AT = { x: 140.5, y: 312.25 };
const SEND_AT = { x: 402.5, y: 520.25 };

/** A stand-in for the author contract, written without a backslash: the name after "Comment by " in the row's label. */
const AUTHOR_FN = `(row) => { const l = String(row.getAttribute("aria-label") || ""); return l.indexOf("Comment by ") === 0 ? l.slice(11) : null; }`;
/** Stand-ins for the reviewed contracts: the fake page answers by marker, so the replies one is only compiled. */
const TEST_CONTRACTS: ExactContracts = {
  author: AUTHOR_FN,
  replies: "(row, id) => ({ complete: true, items: [] })",
  submit: "control",
};

type Reply = { id: string; parent: string; author: string; text: string; own: boolean };
type Box = { tied: boolean; focused: boolean; foreign: boolean; text: string };
type Spot = { x: number; y: number };
interface Fb {
  /** The tab's address, as listed and as location.href. */
  url: string;
  /** What ROUTING_SCRIPT finds structured. */
  structured: string[];
  /** The comment the page's replies are under. */
  parent: string;
  /** The Reply button's middle, or why it cannot be pressed. */
  locate: Spot | string;
  /** Textboxes on the page: tied = this row's, as the composer reading judges. */
  composers: Box[];
  replies: Reply[];
  complete: boolean;
  /** What the author contract answers; after Reply is pressed, `authorAfterPress` if given. */
  author: string | null;
  authorAfterPress?: string | null;
  /** What pressing Reply opens, and what the opened box already holds. */
  onPress: "open" | "open-other" | "open-two" | "open-unfocused" | "open-foreign" | "open-stray" | "nothing";
  prefill: string;
  /** What the focused box holds after typing, given what was typed and what it held. */
  typeAs: (typed: string, was: string) => string;
  /** The tied box's Send control: its middle, or why it cannot be pressed. */
  submit: Spot | string;
  /** What pressing Send does. Posted replies show only after the reload. */
  onSubmit: "post" | "post-two" | "post-other-words" | "post-not-own" | "post-and-hide-old" | "post-dup" | "post-dup-text" | "post-dup-author" | "post-dup-parent" | "nothing";
  /** How a posted reply's words read after the reload, given what the box held. */
  postAs: (said: string) => string;
  /** After the reload: this many readings say the page is still loading; then this address, these replies complete or not. */
  loadingPolls: number;
  urlAfterReload?: string;
  completeAfterReload?: boolean;
  /** The input lands, and then the connection goes without an answer: a lost ack. */
  dropOn?: (method: string, params: Record<string, unknown>) => boolean;
  /** A message box comes up instead of an answer. */
  boxOn?: (method: string, params: Record<string, unknown>) => boolean;
  /** Listed with another debugger address. */
  socket?: string;
}

let replySeq = 600000000001;
const atSpot = (p: Record<string, unknown>, s: Spot): boolean => p.x === s.x && p.y === s.y;

function fakeFacebook(over: Partial<Fb> = {}) {
  const page: Fb = {
    url: THREAD,
    structured: [COMMENT],
    parent: COMMENT,
    locate: REPLY_AT,
    composers: [],
    replies: [],
    complete: true,
    author: AUTHOR,
    onPress: "open",
    prefill: "",
    typeAs: (t, was) => was + t,
    submit: SEND_AT,
    onSubmit: "post",
    postAs: (s) => s,
    loadingPolls: 2,
    ...over,
  };
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const fetched: string[] = [];
  const scripts: string[] = [];
  const pending: Reply[] = [];
  let loading = 0;
  let dialled = 0;
  let closed = 0;

  const box = (o: Partial<Box> = {}): Box => ({ tied: true, focused: true, foreign: false, text: page.prefill, ...o });
  const stop = (reason: string) => JSON.stringify({ v: 1, ok: false, reason });
  const ok = (got: unknown) => JSON.stringify({ v: 1, ok: true, href: page.url, got });

  function evaluate(x: string): string {
    if (x === ROUTING_SCRIPT) {
      const n = page.structured.length;
      return JSON.stringify({ v: 1, ok: true, candidates: n, structured: n, rejected: {}, ids: page.structured });
    }
    scripts.push(x);
    const mark = /\/\*exact:(\w+)\*\//.exec(x)?.[1];
    if (loading > 0) {
      loading--;
      return stop("page-loading");
    }
    if (mark === "locate") return typeof page.locate === "string" ? stop(page.locate) : ok(page.locate);
    if (mark === "composer") {
      const tied = page.composers.filter((b) => b.tied);
      const t = tied.length === 1 ? tied[0] : undefined;
      const focus = page.composers.find((b) => b.focused);
      return ok({ tied: tied.length, focused: !!t?.focused, stray: !!focus && focus !== t, foreign: t?.foreign ?? false, text: t?.text ?? "", author: page.author, submit: t ? page.submit : "submit-unclear" });
    }
    if (mark === "replies") return ok({ complete: page.complete, items: page.replies });
    return "not a script this page knows";
  }

  function act(method: string, params: Record<string, unknown>): void {
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseReleased" && atSpot(params, REPLY_AT)) {
      for (const b of page.composers) b.focused = false;
      const o = page.onPress;
      const was = page.composers;
      if (o === "open") page.composers = [...was, box()];
      if (o === "open-other") page.composers = [...was, box({ tied: false })];
      if (o === "open-two") page.composers = [...was, box(), box({ focused: false })];
      if (o === "open-unfocused") page.composers = [...was, box({ focused: false })];
      if (o === "open-foreign") page.composers = [...was, box({ foreign: true })];
      if (o === "open-stray") page.composers = [...was, box({ focused: false }), box({ tied: false })];
      if (page.authorAfterPress !== undefined) page.author = page.authorAfterPress;
    }
    const focus = page.composers.find((b) => b.focused);
    if (method === "Input.insertText" && focus) focus.text = page.typeAs(String(params.text), focus.text);
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseReleased" && typeof page.submit !== "string" && atSpot(params, page.submit)) {
      const t = page.composers.find((b) => b.tied);
      if (!t) return;
      const said = page.postAs(t.text);
      const one = (o: Partial<Reply> = {}): Reply => ({ id: String(replySeq++), parent: page.parent, author: PAGE_KEY, text: said, own: true, ...o });
      const e = page.onSubmit;
      if (e === "post" || e === "post-and-hide-old") pending.push(one());
      if (e === "post-two") pending.push(one(), one());
      if (e === "post-other-words") pending.push(one({ text: `${said} (edited)` }));
      if (e === "post-not-own") pending.push(one({ own: false, author: FAN_KEY }));
      if (e === "post-and-hide-old") page.replies = [];
      if (e.startsWith("post-dup")) {
        const r = one();
        const copy = { ...r };
        if (e === "post-dup-text") copy.text = `${r.text}!`;
        if (e === "post-dup-author") copy.author = FAN_KEY;
        if (e === "post-dup-parent") copy.parent = OTHER;
        pending.push(r, copy);
      }
      if (e !== "nothing") page.composers = page.composers.filter((b) => !b.tied);
    }
    if (method === "Page.reload") {
      loading = page.loadingPolls;
      page.replies = [...page.replies, ...pending.splice(0)];
      page.composers = [];
      if (page.urlAfterReload) page.url = page.urlAfterReload;
      if (page.completeAfterReload !== undefined) page.complete = page.completeAfterReload;
    }
  }

  const deps: BrowserDeps = {
    base: "http://127.0.0.1:9222",
    fetch: async (url, init) => {
      fetched.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/json/list"))
        return { ok: true, status: 200, text: async () => JSON.stringify([{ id: "A", type: "page", url: page.url, webSocketDebuggerUrl: page.socket ?? "ws://127.0.0.1:9222/devtools/page/A" }]) };
      return { ok: false, status: 404, text: async () => "" };
    },
    dial: async (_url, onText, onClose) => {
      dialled++;
      let open = true;
      return {
        send: (text) => {
          const m = JSON.parse(text) as { id: number; method: string; params: Record<string, unknown> };
          sent.push({ method: m.method, params: m.params });
          if (!open) return;
          const say = (o: unknown) => queueMicrotask(() => open && onText(JSON.stringify(o)));
          if (page.boxOn?.(m.method, m.params)) return say({ method: "Page.javascriptDialogOpening", params: { type: "beforeunload", message: "Leave site?" } });
          if (m.method === "Runtime.evaluate") return say({ id: m.id, result: { result: { type: "string", value: evaluate(String(m.params.expression)) } } });
          act(m.method, m.params);
          if (page.dropOn?.(m.method, m.params)) {
            open = false;
            return void queueMicrotask(() => onClose("gone"));
          }
          say({ id: m.id, result: {} });
        },
        close: () => {
          open = false;
          closed++;
        },
      };
    },
    sleep: async () => {},
  };
  const methods = () => sent.map((s) => s.method);
  const count = (method: string, type?: string) => sent.filter((s) => s.method === method && (type === undefined || s.params.type === type)).length;
  const pressedAt = (s: Spot) => sent.filter((m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mouseReleased" && atSpot(m.params, s)).length;
  /** Each time the coordinator's gate was asked: the reply IDs given, and how many messages had gone to the page by then. */
  const asked: { ids: string[]; at: number }[] = [];
  return { page, deps, sent, fetched, scripts, methods, count, pressedAt, asked, dialled: () => dialled, closed: () => closed, inputs: () => sent.filter((s) => s.method.startsWith("Input.")).length };
}
type Fake = ReturnType<typeof fakeFacebook>;

const seenReasons = new Set<string>();
/** The sender alone, with TEST_CONTRACTS, and a stand-in for the coordinator's gate that answers `gate` (yes by default). */
async function shoot(fb: Fake, over: Partial<{ postId: string; commentId: string; text: string; gate: () => Promise<boolean> }> = {}): Promise<ExactResult> {
  const sender = exactSender(fb.deps, TEST_CONTRACTS)!;
  const r = await sender.send({ postId: over.postId ?? POST, commentId: over.commentId ?? COMMENT }, over.text ?? DRAFT, async (ids) => {
    fb.asked.push({ ids: [...ids], at: fb.sent.length });
    return over.gate ? await over.gate() : true;
  });
  seenReasons.add(r.reason);
  return r;
}
const is = (r: ExactResult, outcome: string, step: string, reason: string) => r.outcome === outcome && r.step === step && r.reason === reason;
const fanReply = (id = "600000000000", o: Partial<Reply> = {}): Reply => ({ id, parent: COMMENT, author: FAN_KEY, text: "Me too", own: false, ...o });

console.log("the request is refused before anything is asked of the browser");
{
  const cases: [string, Parameters<typeof shoot>[1], string][] = [
    ["a post that is not a number", { postId: "abc" }, "bad-post-id"],
    ["a comment that is not a number", { commentId: "abc" }, "bad-comment-id"],
    ["a comment number spelled with a leading zero", { commentId: `0${COMMENT}` }, "bad-comment-id"],
    ["a comment that is its post", { commentId: POST }, "bad-comment-id"],
    ["an empty draft", { text: "   " }, "bad-draft"],
    ["a draft over two lines", { text: "one\ntwo" }, "bad-draft"],
    ["a draft too long", { text: "x".repeat(DRAFT_MAX + 1) }, "bad-draft"],
    ["a draft with a control character", { text: "hi\u0007" }, "bad-draft"],
  ];
  for (const [name, over, reason] of cases) {
    const fb = fakeFacebook();
    const r = await shoot(fb, over);
    check(`${name}: refused (${reason}), browser never asked, gate never asked`, is(r, "refused", "request", reason) && fb.fetched.length === 0 && fb.asked.length === 0, r);
  }
}

console.log("\nthe production contracts are none: there is no sender at all");
{
  check("EXACT_CONTRACTS is null (author ownership, thread coverage and a real-page fixture are all missing)", EXACT_CONTRACTS === null);
  const fb = fakeFacebook();
  check("exactSender with them: null, and the browser never asked", exactSender(fb.deps, EXACT_CONTRACTS) === null && fb.fetched.length === 0 && fb.dialled() === 0);
  // As a contract built at run time could be, whatever its type says.
  const forged: [string, unknown][] = [
    ["a contract posting by Enter", { ...TEST_CONTRACTS, submit: "enter" }],
    ["a contract with no author reading", { replies: TEST_CONTRACTS.replies, submit: "control" }],
    ["a contract with no replies reading", { author: TEST_CONTRACTS.author, submit: "control" }],
  ];
  for (const [name, c] of forged) check(`${name}: no sender`, exactSender(fb.deps, JSON.parse(JSON.stringify(c)) as ExactContracts) === null);
  check("…while every contract present gives one (the test stand-ins)", exactSender(fb.deps, TEST_CONTRACTS) !== null && fb.fetched.length === 0);
}

console.log("\nwrong tab, thread or comment: refused, no input, gate never asked");
{
  const cases: [string, Partial<Fb>, string, string][] = [
    ["the tab on another post", { url: `https://www.facebook.com/examplepage/posts/200000000009?comment_id=${COMMENT}` }, "row", "wrong-thread"],
    ["the tab on a post named by a pfbid token, not this number", { url: `https://www.facebook.com/examplepage/posts/pfbid0${"a".repeat(30)}?comment_id=${COMMENT}` }, "row", "wrong-thread"],
    ["the tab on a page whose thread is not known exactly", { url: "https://www.facebook.com/watch/?v=123456789" }, "row", "unsupported-thread"],
    ["the tab on this post, naming another comment", { url: OTHER_THREAD }, "row", "wrong-comment"],
    ["the tab on this post, at a reply", { url: `${POST_URL}?comment_id=${COMMENT}&reply_comment_id=${OTHER}` }, "row", "wrong-comment"],
    ["the tab at a sign-in page", { url: "https://www.facebook.com/login/?next=x" }, "row", "auth-or-checkpoint"],
    ["the comment not a structured row there", { structured: [OTHER] }, "row", "not-structured"],
    ["two rows naming the comment", { locate: "many-rows" }, "row", "many-rows"],
    ["its Reply drawn over by something else", { locate: "reply-covered" }, "row", "reply-covered"],
    ["its Reply out of view", { locate: "reply-offscreen" }, "row", "reply-offscreen"],
    ["a page answering words of its own", { locate: "Click here to continue" }, "row", "unreadable"],
  ];
  for (const [name, over, step, reason] of cases) {
    const fb = fakeFacebook(over);
    const r = await shoot(fb);
    check(`${name}: refused (${reason})`, is(r, "refused", step, reason) && fb.inputs() === 0 && fb.asked.length === 0, { r, m: fb.methods() });
  }
  const m = fakeFacebook({ url: `https://m.facebook.com/examplepage/posts/${POST}` });
  const rm = await shoot(m);
  check("a tab on another Facebook host: refused at the tab, never connected", is(rm, "refused", "tab", "off-origin") && m.dialled() === 0, rm);
  const s = fakeFacebook({ socket: "ws://203.0.113.9:9222/devtools/page/A" });
  const rs = await shoot(s);
  check("a tab listed at another machine's debugger: refused, never connected", is(rs, "refused", "tab", "browser-unreachable") && s.dialled() === 0, rs);
}

console.log("\na post known only by a pfbid, in the one shape seen: its exact opaque key, nothing near it");
{
  // Synthetic tokens and owner segments only.
  const TOKEN = `pfbid0${"Ab1".repeat(10)}`;
  const KEY = `pfbid:examplepage:${TOKEN}`;
  const at = (owner: string, token: string) => `https://www.facebook.com/${owner}/posts/${token}?comment_id=${COMMENT}`;
  const ok = await shoot(fakeFacebook({ url: at("examplepage", TOKEN), replies: [fanReply()] }), { postId: KEY });
  check("the tab on that post, asked by its exact key: verified, the reply's number numeric", ok.outcome === "verified" && /^6\d{11}$/.test(ok.replyId ?? ""), ok);
  const cases: [string, string, string, string, string][] = [
    ["another pfbid on the same owner", at("examplepage", `pfbid0${"Ab2".repeat(10)}`), KEY, "row", "wrong-thread"],
    ["the same pfbid on another owner", at("otherpage", TOKEN), KEY, "row", "wrong-thread"],
    ["the same pfbid on the owner re-cased", at("ExamplePage", TOKEN), KEY, "row", "wrong-thread"],
    ["the same pfbid re-cased", at("examplepage", TOKEN.replace("Ab1", "ab1")), KEY, "row", "wrong-thread"],
    ["a numeric post asked, the tab on the pfbid", at("examplepage", TOKEN), POST, "row", "wrong-thread"],
    ["the pfbid on an unrelated first segment (groups)", at("groups", TOKEN), "pfbid:groups:" + TOKEN, "request", "bad-post-id"],
    ["the bare pfbid as the post", at("examplepage", TOKEN), TOKEN, "request", "bad-post-id"],
    ["the thread key as the post", at("examplepage", TOKEN), `posts:examplepage:${TOKEN}`, "request", "bad-post-id"],
    ["the pfbid in a permalink.php query", `https://www.facebook.com/permalink.php?story_fbid=${TOKEN}&id=${PAGE_ID}&comment_id=${COMMENT}`, KEY, "row", "wrong-thread"],
  ];
  for (const [name, url, postId, step, reason] of cases) {
    const fb = fakeFacebook({ url });
    const r = await shoot(fb, { postId });
    check(`${name}: refused (${reason}), no input, gate never asked`, is(r, "refused", step, reason) && fb.inputs() === 0 && fb.asked.length === 0, r);
  }
  check("an opaque key as the comment: bad-comment-id", is(await shoot(fakeFacebook({ url: at("examplepage", TOKEN) }), { postId: KEY, commentId: KEY }), "refused", "request", "bad-comment-id"));
  check("…and with the production contracts there is still no sender", exactSender(fakeFacebook().deps, EXACT_CONTRACTS) === null);
}

console.log("\nbefore: what is there already stops it");
{
  const cases: [string, Partial<Fb>, string][] = [
    ["a reply box of this row's already open", { composers: [{ tied: true, focused: false, foreign: false, text: "" }] }, "composer-open"],
    ["the author's name not read", { author: null }, "author-unclear"],
    ["the author's name with an edge space", { author: ` ${AUTHOR}` }, "author-unclear"],
    ["the author's name over two lines", { author: `${AUTHOR}\nx` }, "author-unclear"],
    ["replies collapsed, not all shown", { complete: false }, "replies-incomplete"],
    ["the page has already replied", { replies: [fanReply("600000000000", { author: PAGE_KEY, own: true })] }, "already-replied"],
    ["one reply shown twice with different words", { replies: [fanReply(), fanReply("600000000000", { text: "Me three" })] }, "conflicting-copies"],
    ["one reply shown twice by different authors", { replies: [fanReply(), fanReply("600000000000", { author: PAGE_KEY })] }, "conflicting-copies"],
    ["one reply shown twice, once as the page's", { replies: [fanReply(), fanReply("600000000000", { own: true })] }, "conflicting-copies"],
    ["one reply shown twice under different comments", { replies: [fanReply(), fanReply("600000000000", { parent: OTHER })] }, "conflicting-copies"],
    ["a reply under another comment", { replies: [fanReply("600000000000", { parent: OTHER })] }, "unreadable"],
  ];
  for (const [name, over, reason] of cases) {
    const fb = fakeFacebook(over);
    const r = await shoot(fb);
    check(`${name}: refused (${reason}), no input, gate never asked`, is(r, "refused", "before", reason) && fb.inputs() === 0 && fb.asked.length === 0, r);
  }
}

console.log("\nthe whole send, once: Reply, the draft, the gate, the Send control; verified only from the page read afresh");
{
  const fb = fakeFacebook({ replies: [fanReply()] });
  const r = await shoot(fb);
  check("verified, with the new reply's number", r.outcome === "verified" && r.step === "receipt" && /^6\d{11}$/.test(r.replyId ?? ""), r);
  const sendAt = fb.sent.findIndex((s) => s.method === "Input.dispatchMouseEvent" && atSpot(s.params, SEND_AT));
  check("the gate asked once, with the reply numbers seen before", fb.asked.length === 1 && same(fb.asked[0]!.ids, ["600000000000"]), fb.asked);
  check("…after the draft was typed, and right before the Send press: nothing went to the page between", fb.methods().indexOf("Input.insertText") < fb.asked[0]!.at && sendAt === fb.asked[0]!.at, { asked: fb.asked, sendAt });
  check("one Reply press, one typing, one Send press, one reload", same(r.input, { presses: 1, typed: 1, submits: 1, reloads: 1 }), r.input);
  const mouse = fb.sent.filter((s) => s.method === "Input.dispatchMouseEvent");
  check(
    "two presses, each moved, pressed, let go: first at Reply's middle, then at Send's",
    same(mouse.map((s) => s.params.type), ["mouseMoved", "mousePressed", "mouseReleased", "mouseMoved", "mousePressed", "mouseReleased"]) &&
      mouse.slice(0, 3).every((s) => atSpot(s.params, REPLY_AT)) &&
      mouse.slice(3).every((s) => atSpot(s.params, SEND_AT)),
    mouse,
  );
  check("typed once, exactly the draft", fb.count("Input.insertText") === 1 && fb.sent.find((s) => s.method === "Input.insertText")?.params.text === DRAFT);
  check("no key of any kind pressed: not Enter, nothing", fb.count("Input.dispatchKeyEvent") === 0, fb.methods());
  check("Send pressed after typing, and the reload after Send", fb.methods().indexOf("Input.insertText") < fb.sent.findIndex((s) => s.method === "Input.dispatchMouseEvent" && atSpot(s.params, SEND_AT)) && fb.sent.findIndex((s) => s.method === "Input.dispatchMouseEvent" && atSpot(s.params, SEND_AT)) < fb.methods().indexOf("Page.reload"));
  check("one reload, and no navigation, new tab, closed tab or message box answered", fb.count("Page.reload") === 1 && !fb.methods().some((m) => /navigate|Target\.|handleJavaScriptDialog/.test(m)), fb.methods());
  check("the browser was asked for its list once, and nothing else over http", same(fb.fetched, ["GET http://127.0.0.1:9222/json/list"]), fb.fetched);
  check("each in-page script is one valid script", fb.scripts.length > 0 && fb.scripts.every((x) => { try { new Script(x); return true; } catch { return false; } }));
  check("…written without a backslash", fb.scripts.every((x) => !x.includes("\\")));

  const slow = fakeFacebook({ loadingPolls: 6 });
  const rs = await shoot(slow);
  check("a reload slow to settle is waited for, read only, then verified", rs.outcome === "verified" && slow.count("Page.reload") === 1, rs);
  const bare = fakeFacebook({ url: POST_URL });
  const rb = await shoot(bare);
  check("the tab on the post, naming no comment: verified", rb.outcome === "verified", rb);
  const perma = fakeFacebook({ url: `https://www.facebook.com/permalink.php?story_fbid=${POST}&id=${PAGE_ID}` });
  const rp = await shoot(perma);
  check("the tab on the post's permalink: verified", rp.outcome === "verified", rp);
  const moved = fakeFacebook({ urlAfterReload: `https://www.facebook.com/permalink.php?story_fbid=${POST}&id=${PAGE_ID}` });
  const rmv = await shoot(moved);
  check("the reload landing on the same post by another link (another thread key): unresolved (wrong-thread)", is(rmv, "unresolved", "receipt", "wrong-thread"), rmv);
}

console.log("\nthe gate says no, or cannot answer: abandoned, typed but never sent");
{
  for (const [name, gate] of [
    ["the gate says no", async () => false],
    ["the gate throws", async () => { throw new Error("ledger gone"); }],
  ] as const) {
    const fb = fakeFacebook();
    const r = await shoot(fb, { gate });
    check(`${name}: abandoned at submit (held-back), typed once, Send never pressed, no reload`, is(r, "abandoned", "submit", "held-back") && fb.asked.length === 1 && r.input.typed === 1 && r.input.submits === 0 && fb.pressedAt(SEND_AT) === 0 && fb.count("Page.reload") === 0, r);
  }
}

console.log("\nthe normal page: the post's own comment box and other people's replies are not this reply's");
{
  const main: Box = { tied: false, focused: false, foreign: false, text: "" };
  const fb = fakeFacebook({ composers: [{ ...main }] });
  const r = await shoot(fb);
  check("the post's comment box on the page, not this row's: verified", r.outcome === "verified", r);
  const f2 = fakeFacebook({ composers: [{ ...main, focused: true }] });
  const r2 = await shoot(f2);
  check("…even with the keyboard in it before Reply (Reply moves it to this row's box): verified", r2.outcome === "verified", r2);
  const seen = fakeFacebook({ replies: [fanReply()] });
  const rs = await shoot(seen);
  check("another person's reply there before and after: verified", rs.outcome === "verified", rs);
  const twice = fakeFacebook({ replies: [fanReply(), fanReply()] });
  const rt = await shoot(twice);
  check("another person's reply shown twice, alike: taken once, verified, the gate given its number once", rt.outcome === "verified" && same(twice.asked[0]?.ids, ["600000000000"]), rt);
}

console.log("\nthe prefilled author: nothing, or exactly the comment author's name and one space; then exactly that and the draft");
{
  const ok: [string, Partial<Fb>][] = [
    ["an empty box", { prefill: "" }],
    // An empty paragraph reads as one line break, before and after typing into it.
    ["an empty box read as one empty line", { prefill: "\n", typeAs: (t) => `${t}\n` }],
    ["the author's name and a space", { prefill: `${AUTHOR} ` }],
    ["the author's name and a no-break space, posted with a space", { prefill: `${AUTHOR}${NBSP}`, postAs: (s) => s.replace(NBSP, " ") }],
  ];
  for (const [name, over] of ok) {
    const fb = fakeFacebook(over);
    const r = await shoot(fb);
    check(`${name}: verified, the draft typed once and nothing else`, r.outcome === "verified" && fb.count("Input.insertText") === 1 && fb.sent.find((s) => s.method === "Input.insertText")?.params.text === DRAFT, r);
  }
  const bad: [string, Partial<Fb>, string, string][] = [
    ["someone else's name", { prefill: "Ben Lee " }, "composer", "composer-not-empty"],
    ["the author's name with no space after", { prefill: AUTHOR }, "composer", "composer-not-empty"],
    ["the author's name with two spaces", { prefill: `${AUTHOR}  ` }, "composer", "composer-not-empty"],
    ["the author's name and words", { prefill: `${AUTHOR} hello` }, "composer", "composer-not-empty"],
    ["a space before the author's name", { prefill: ` ${AUTHOR} ` }, "composer", "composer-not-empty"],
    ["words of its own", { prefill: "hello" }, "composer", "composer-not-empty"],
    ["the author's name changing once Reply is pressed", { prefill: `${AUTHOR} `, authorAfterPress: "Ben Lee" }, "composer", "author-changed"],
    ["the name gone when typing", { prefill: `${AUTHOR} `, typeAs: (t) => t }, "typed", "typed-not-sent"],
    ["the draft typed twice over", { typeAs: (t, was) => was + t + t }, "typed", "typed-not-sent"],
    ["a space added after the draft", { typeAs: (t, was) => `${was}${t} ` }, "typed", "typed-not-sent"],
  ];
  for (const [name, over, step, reason] of bad) {
    const fb = fakeFacebook(over);
    const r = await shoot(fb);
    check(`${name}: abandoned (${reason}), gate never asked, Send never pressed`, is(r, "abandoned", step, reason) && fb.pressedAt(SEND_AT) === 0 && fb.asked.length === 0 && (step === "typed" || fb.count("Input.insertText") === 0), r);
  }
  const lost = fakeFacebook({ prefill: `${AUTHOR} `, postAs: (s) => s.slice(AUTHOR.length + 1) });
  const rl = await shoot(lost);
  check("posted, but read back without the name: unresolved (words-differ)", is(rl, "unresolved", "receipt", "words-differ"), rl);
}

console.log("\nthe reply box: anything short of exactly one of this row's, focused, abandons, untyped");
{
  const cases: [string, Partial<Fb>, string][] = [
    ["Reply opened a box that is not this row's", { onPress: "open-other" }, "composer-not-tied"],
    ["Reply opened two of this row's", { onPress: "open-two" }, "many-composers"],
    ["Reply opened none", { onPress: "nothing" }, "no-composer"],
    ["the box never took the keyboard", { onPress: "open-unfocused" }, "composer-not-focused"],
    ["the keyboard in another box", { onPress: "open-stray" }, "composer-not-tied"],
    ["the box is in another window", { onPress: "open-foreign" }, "composer-in-other-window"],
  ];
  for (const [name, over, reason] of cases) {
    const fb = fakeFacebook(over);
    const r = await shoot(fb);
    check(`${name}: abandoned (${reason}), nothing typed, gate never asked, Send never pressed`, is(r, "abandoned", "composer", reason) && fb.count("Input.insertText") === 0 && fb.asked.length === 0 && fb.pressedAt(SEND_AT) === 0, r);
  }
  const box = fakeFacebook({ boxOn: (m, p) => m === "Input.dispatchMouseEvent" && p.type === "mousePressed" });
  const rb = await shoot(box);
  const dismissed = box.sent.filter((s) => s.method === "Page.handleJavaScriptDialog");
  check("a message box on pressing Reply: dismissed, never accepted, abandoned untyped", is(rb, "abandoned", "composer", "press-failed") && dismissed.length === 1 && dismissed[0]!.params.accept === false && box.count("Input.insertText") === 0, { rb, dismissed });
}

console.log("\nthe Send control: exactly one, usable, in view and hit, or abandoned unsent");
{
  for (const reason of ["submit-unclear", "submit-unusable", "submit-offscreen", "submit-covered"]) {
    const fb = fakeFacebook({ submit: reason });
    const r = await shoot(fb);
    check(`${reason}: abandoned at submit, typed once, gate never asked, Send never pressed, no key, no reload`, is(r, "abandoned", "submit", reason) && r.input.typed === 1 && r.input.submits === 0 && fb.asked.length === 0 && fb.pressedAt(SEND_AT) === 0 && fb.count("Input.dispatchKeyEvent") === 0 && fb.count("Page.reload") === 0, r);
  }
}

console.log("\na lost answer to the Send press: unresolved, never pressed again");
{
  for (const [name, type] of [["the press's answer lost", "mousePressed"], ["the let-go's answer lost", "mouseReleased"]] as const) {
    const fb = fakeFacebook({ dropOn: (m, p) => m === "Input.dispatchMouseEvent" && p.type === type && atSpot(p, SEND_AT) });
    const r = await shoot(fb);
    check(`${name}: unresolved at submit`, is(r, "unresolved", "submit", "submit-unacknowledged") && r.input.submits === 1 && fb.asked.length === 1, r);
    check("…Send pressed at most once, no key, no reload, no read after", fb.pressedAt(SEND_AT) <= 1 && fb.count("Input.dispatchKeyEvent") === 0 && fb.count("Page.reload") === 0, fb.methods());
  }
  const rl = fakeFacebook({ dropOn: (m) => m === "Page.reload" });
  const rr = await shoot(rl);
  check("the reload's answer lost: unresolved, Send not pressed again", is(rr, "unresolved", "receipt", "reload-failed") && rl.pressedAt(SEND_AT) === 1, rr);
  const lb = fakeFacebook({ boxOn: (m) => m === "Page.reload" });
  const rlb = await shoot(lb);
  const stay = lb.sent.filter((s) => s.method === "Page.handleJavaScriptDialog");
  check("'leave this page?' at the reload: answered stay, unresolved", is(rlb, "unresolved", "receipt", "reload-failed") && stay.length === 1 && stay[0]!.params.accept === false, { rlb, stay });
}

console.log("\nthe receipt, after an independent reload: one new reply, the page's, under this comment, its words; copies alike taken once");
{
  const cases: [string, Partial<Fb>, string][] = [
    ["Send posted nothing", { onSubmit: "nothing" }, "no-new-reply"],
    ["two new replies", { onSubmit: "post-two" }, "many-new-replies"],
    ["the new reply's words differ", { onSubmit: "post-other-words" }, "words-differ"],
    ["the new reply is not the page's", { onSubmit: "post-not-own" }, "not-own-reply"],
    ["the new reply shown twice, with different words", { onSubmit: "post-dup-text" }, "conflicting-copies"],
    ["the new reply shown twice, by different authors", { onSubmit: "post-dup-author" }, "conflicting-copies"],
    ["the new reply shown twice, under different comments", { onSubmit: "post-dup-parent" }, "conflicting-copies"],
    ["a reply seen before is gone", { replies: [fanReply()], onSubmit: "post-and-hide-old" }, "replies-gone"],
    ["replies collapsed after the reload", { completeAfterReload: false }, "replies-incomplete"],
    ["the reload landed on another thread", { urlAfterReload: `https://www.facebook.com/examplepage/posts/200000000009?comment_id=${COMMENT}` }, "wrong-thread"],
    ["the reload landed at a checkpoint", { urlAfterReload: "https://www.facebook.com/checkpoint/1" }, "auth-or-checkpoint"],
    ["the page never settles", { loadingPolls: 10_000 }, "page-loading"],
  ];
  for (const [name, over, reason] of cases) {
    const fb = fakeFacebook(over);
    const r = await shoot(fb);
    check(`${name}: unresolved (${reason}), Send once, one reload`, is(r, "unresolved", "receipt", reason) && fb.pressedAt(SEND_AT) === 1 && fb.count("Page.reload") === 1, r);
  }
  const dup = fakeFacebook({ onSubmit: "post-dup" });
  const rd = await shoot(dup);
  check("the new reply shown twice, alike in comment, author and words: one reply, verified with its number", rd.outcome === "verified" && dup.page.replies.filter((x) => x.id === rd.replyId).length === 2, rd);
}

console.log("\nreading replies and the prefix, directly");
{
  const r = (o: Partial<Reply> = {}) => fanReply("600000000000", o);
  const one = readReplies({ complete: true, items: [r(), r(), r()] }, COMMENT);
  check("three alike copies of one reply: one item, no conflict", !!one && one.items.length === 1 && !one.conflict, one);
  for (const [what, o] of [["words", { text: "x" }], ["author", { author: PAGE_KEY }], ["ownership", { own: true }], ["comment", { parent: OTHER }]] as const) {
    const got = readReplies({ complete: true, items: [r(), r(o)] }, COMMENT);
    check(`copies differing in ${what}: a conflict`, !!got && got.conflict, got);
  }
  check("a reply under another comment, alone: unreadable", readReplies({ complete: true, items: [r({ parent: OTHER })] }, COMMENT) === null);
  check("a reply with a field more: unreadable", readReplies({ complete: true, items: [{ ...r(), extra: 1 }] }, COMMENT) === null);
  check("a reply with no author: unreadable", readReplies({ complete: true, items: [r({ author: "" })] }, COMMENT) === null);
  check("the comment itself as its own reply: unreadable", readReplies({ complete: true, items: [r({ id: COMMENT })] }, COMMENT) === null);
  const yes = ["", "\n", `${AUTHOR} `, `${AUTHOR}${NBSP}`, `${AUTHOR} \n`];
  const no = [AUTHOR, `${AUTHOR}  `, ` ${AUTHOR} `, `${AUTHOR} hi`, "Ben Lee ", "hello", " ", `${AUTHOR.toLowerCase()} `, `${AUTHOR}\n `];
  check("prefixes taken: nothing, or the exact name and one space", yes.every((t) => prefixOf(t, AUTHOR) !== null), yes.map((t) => prefixOf(t, AUTHOR)));
  check("prefixes refused: anything else", no.every((t) => prefixOf(t, AUTHOR) === null), no.map((t) => prefixOf(t, AUTHOR)));
}

// ——— the whole call path: the real scheduler, the real coordinator and its one claim, the real sender ———

const FAN_ID = "300000000001";
/** One owner's storage and clock, and what the fake listing shows. The listing, probe, recheck and draft are the only fakes. */
function scheduled() {
  return { sql: memorySql(), t: T0, comments: [] as Record<string, unknown>[], handled: new Set<string>(), calls: { probe: 0, list: 0, recheck: 0, ask: 0 }, reports: [] as RunRecord[] };
}
type Sched = ReturnType<typeof scheduled>;
function listingOf(w: Sched): FacebookAdapter {
  return {
    probe: async () => (w.calls.probe++, { ok: true, pageId: PAGE_ID, observedAt: w.t }),
    list: async () => (w.calls.list++, { ok: true, coverage: { complete: true, from: 0 }, items: w.comments.map((c) => ({ ...c, observedAt: w.t })) }),
    recheck: async (postId, commentId) => {
      w.calls.recheck++;
      const c = w.comments.find((x) => x.postId === postId && x.commentId === commentId);
      return c ? { ok: true, item: { ...c, observedAt: w.t } } : { ok: false };
    },
  };
}
function schedulerOver(w: Sched, sender: SendPort | null): FacebookReplies {
  return new FacebookReplies({
    sql: w.sql,
    person: OWNER,
    clock: () => w.t,
    handled: async () => new Set(w.handled),
    adapter: listingOf(w),
    sender,
    ask: async () => (w.calls.ask++, DRAFT),
    report: async (r) => void w.reports.push(r),
  });
}
function fanComment(w: Sched, id: string, over: Record<string, unknown> = {}): string {
  w.comments.push({ postId: POST, postAuthorId: PAGE_ID, commentId: id, parentId: POST, commentAuthorId: FAN_ID, createdAt: w.t - 1000, text: "When do you open?", ...over });
  return id;
}
const turnOn = (w: Sched) => {
  enable(w.sql, OWNER, { pageId: PAGE_ID, postIds: [POST] }, w.t);
  w.t += 60_000;
};
const claimOf = (w: Sched, id = COMMENT) => claims(w.sql, OWNER).find((c) => c.commentId === id);
const reasonOf = (r: unknown) => (r as RunRecord).reason;

/**
 * Turned on, the baseline taken (touching no page), then one new comment and one scheduled tick through the real
 * sender over `fb`. `whileTyping` runs as the draft lands in the box: after the claim, before the gate.
 */
async function scheduledSend(over: Partial<Fb> = {}, whileTyping?: (w: Sched) => void) {
  const w = scheduled();
  const fb = fakeFacebook({
    ...over,
    dropOn: (m, p) => {
      if (m === "Input.insertText") whileTyping?.(w);
      return over.dropOn?.(m, p) ?? false;
    },
  });
  turnOn(w);
  const s = schedulerOver(w, exactSender(fb.deps, TEST_CONTRACTS));
  const b = await s.tick();
  if (b.outcome !== "baseline" || fb.fetched.length !== 0) throw new Error(`no clean baseline: ${JSON.stringify(b)}`);
  fanComment(w, COMMENT);
  w.t += EVERY_MS;
  const r = await s.tick();
  return { w, fb, s, r };
}

console.log("\nthe scheduler with the production contracts: not ready, nothing asked of anything");
{
  const w = scheduled();
  const fb = fakeFacebook();
  turnOn(w);
  fanComment(w, COMMENT);
  const s = schedulerOver(w, exactSender(fb.deps, EXACT_CONTRACTS));
  check("no wake", s.nextWake() === null);
  const r = await s.tick();
  check("a tick anyway: not-ready, no exact sender", r.outcome === "not-ready" && reasonOf(r) === "no exact sender: its page contracts are not verified", r);
  check("…no probe, listing, recheck or draft; no baseline; nothing claimed", Object.values(w.calls).every((n) => n === 0) && w.sql.exec("SELECT 1 FROM fb_replies_gen_baseline_done").toArray().length === 0 && claims(w.sql, OWNER).length === 0, w.calls);
  check("…and the browser never asked: no list, no connection, no input", fb.fetched.length === 0 && fb.dialled() === 0 && fb.inputs() === 0);
  check("…its status: on, but no sender and no wake", same(s.status() && { active: s.status()!.active, sender: s.status()!.sender, nextWake: s.status()!.nextWake }, { active: true, sender: false, nextWake: null }), s.status());
  await s.tick();
  await s.tick();
  check("…three ticks, reported once", w.reports.filter((x) => x.outcome === "not-ready").length === 1, w.reports);
}

console.log("\na scheduled send through the real sender: one claim, one Reply, one Send, one reload, verified");
{
  const w = scheduled();
  // An earlier comment the owner already answered by hand: backlog at enable, so never touched.
  const earlier = fanComment(w, "500000000009", { createdAt: w.t - 600_000 });
  const fb = fakeFacebook({ replies: [fanReply()] });
  turnOn(w);
  const s = schedulerOver(w, exactSender(fb.deps, TEST_CONTRACTS));
  check("on, with every contract: due now", s.nextWake() === w.t);
  const b = await s.tick();
  check("tick 1: the baseline only; the browser never asked, nothing claimed or drafted", b.outcome === "baseline" && (b as RunRecord).count === 1 && fb.fetched.length === 0 && claims(w.sql, OWNER).length === 0 && w.calls.ask === 0, b);
  w.t += 2 * 60_000;
  fanComment(w, COMMENT);
  w.t += EVERY_MS - 2 * 60_000;
  const r = await s.tick();
  const replyId = (r as RunRecord).replyId;
  check("tick 2: verified, for the new comment, with the reply the sender read back", r.outcome === "verified" && (r as RunRecord).commentId === COMMENT && /^6\d{11}$/.test(replyId ?? ""), r);
  const all = claims(w.sql, OWNER);
  check("…exactly one claim in all, verified, with that reply", all.length === 1 && all[0]!.commentId === COMMENT && all[0]!.state === "verified" && all[0]!.replyId === replyId, all);
  const row = w.sql.exec("SELECT before_ids FROM fb_autoreply WHERE comment_id = ?", COMMENT).toArray()[0];
  check("…holding the reply numbers the sender saw before Send", row?.before_ids === JSON.stringify(["600000000000"]), row);
  check("…one Reply press, one typing of the draft, one Send press, one reload, no key", fb.pressedAt(REPLY_AT) === 1 && fb.count("Input.insertText") === 1 && fb.pressedAt(SEND_AT) === 1 && fb.count("Page.reload") === 1 && fb.count("Input.dispatchKeyEvent") === 0, fb.methods());
  const posted = fb.page.replies.find((x) => x.id === replyId);
  check("…on the page: that reply, the page's own, under the comment, with the draft's words", posted?.own === true && posted.parent === COMMENT && posted.text === DRAFT, posted);
  check("…and the earlier comment never claimed", !claimOf(w, earlier));
  check("…reported to the owner as verified, with the IDs", w.reports.some((x) => x.outcome === "verified" && x.commentId === COMMENT && x.replyId === replyId), w.reports);
  const inputs = fb.inputs();
  const fetched = fb.fetched.length;
  w.t += EVERY_MS;
  const r2 = await s.tick();
  check("tick 3: nothing; the browser not asked again, nothing pressed", r2.outcome === "nothing" && fb.inputs() === inputs && fb.fetched.length === fetched, r2);
}

console.log("\nthe last gate, right before Send, through the scheduler: anything changed while typing holds it back");
{
  const cases: [string, (w: Sched) => void, string][] = [
    ["turned off", (w) => disable(w.sql, OWNER, w.t), "turned off before sending"],
    ["turned off and on again (another enable)", (w) => enable(w.sql, OWNER, { pageId: PAGE_ID, postIds: [POST] }, w.t), "turned off and on, or changed, before sending"],
    ["marked handled by the owner", (w) => w.handled.add(COMMENT), "marked handled by the owner"],
    ["the reading gone stale", (w) => (w.t += FRESH_MS + 1), "read too long ago"],
  ];
  for (const [what, change, reason] of cases) {
    const { w, fb, r } = await scheduledSend({}, change);
    check(`${what} while the draft was typed: abandoned (${reason}), typed once, Send never pressed, no reload`, r.outcome === "abandoned" && reasonOf(r) === reason && fb.count("Input.insertText") === 1 && fb.pressedAt(SEND_AT) === 0 && fb.count("Page.reload") === 0 && claimOf(w)?.state === "abandoned", { r, st: claimOf(w) });
  }
  const { w, fb, s } = await scheduledSend({}, (x) => x.handled.add(COMMENT));
  const inputs = fb.inputs();
  w.t += EVERY_MS;
  const again = await s.tick();
  check("…and the next tick never tries that comment again", again.outcome === "nothing" && fb.inputs() === inputs, again);
}

console.log("\nthe sender stopping before Send, through the scheduler: abandoned with its reason, never retried");
{
  for (const [what, over, reason] of [
    ["the tab on another post", { url: `https://www.facebook.com/examplepage/posts/200000000009?comment_id=${COMMENT}` }, "wrong-thread"],
    ["Reply opened no box", { onPress: "nothing" }, "no-composer"],
    ["the Send control covered", { submit: "submit-covered" }, "submit-covered"],
  ] as const) {
    const { w, fb, s, r } = await scheduledSend(over as Partial<Fb>);
    check(`${what}: abandoned (${reason}), Send never pressed`, r.outcome === "abandoned" && reasonOf(r) === reason && fb.pressedAt(SEND_AT) === 0 && claimOf(w)?.state === "abandoned", { r, st: claimOf(w) });
    const inputs = fb.inputs();
    w.t += EVERY_MS;
    const again = await s.tick();
    check("…the next tick is not halted, and leaves that comment alone", again.outcome === "nothing" && fb.inputs() === inputs, again);
  }
}

console.log("\nambiguity after Send, through the scheduler: unresolved, never retried, every later send halted");
{
  for (const [what, over, reason] of [
    ["the Send press's answer lost", { dropOn: (m: string, p: Record<string, unknown>) => m === "Input.dispatchMouseEvent" && p.type === "mouseReleased" && atSpot(p, SEND_AT) }, "submit-unacknowledged"],
    ["no new reply after the reload", { onSubmit: "nothing" }, "no-new-reply"],
    ["the new reply shown twice, differently", { onSubmit: "post-dup-text" }, "conflicting-copies"],
  ] as const) {
    const { w, fb, s, r } = await scheduledSend(over as Partial<Fb>);
    check(`${what}: unresolved (${reason}), Send pressed once at most`, r.outcome === "unresolved" && reasonOf(r) === reason && fb.pressedAt(SEND_AT) <= 1 && claimOf(w)?.state === "unresolved", { r, st: claimOf(w) });
    const inputs = fb.inputs();
    fanComment(w, OTHER);
    w.t += EVERY_MS;
    const halted = await s.tick();
    check("…the next tick halts on it: nothing claimed, nothing pressed", halted.outcome === "halted" && (halted as RunRecord).commentId === COMMENT && fb.inputs() === inputs && !claimOf(w, OTHER), halted);
    if (reason !== "submit-unacknowledged") continue;
    // The owner looks, and settles it by hand; then a later comment may go, on its own thread, and the first never again.
    check("the owner settles it by hand", settleByOwner(w.sql, OWNER, COMMENT, w.t) && claimOf(w)?.state === "settled-by-owner");
    const other = fakeFacebook({ url: OTHER_THREAD, structured: [OTHER], parent: OTHER });
    w.t += EVERY_MS;
    const next = await schedulerOver(w, exactSender(other.deps, TEST_CONTRACTS)).tick();
    check("…then the next comment is sent and verified, and the settled one is never sent again", next.outcome === "verified" && (next as RunRecord).commentId === OTHER && claimOf(w)?.state === "settled-by-owner" && fb.inputs() === inputs, next);
  }
}

console.log("\nthe receipt through the scheduler: a mention prefix, and one reply shown twice alike");
{
  const { w, fb, r } = await scheduledSend({ prefill: `${AUTHOR} `, onSubmit: "post-dup" });
  const replyId = (r as RunRecord).replyId;
  check("verified, the one reply taken once from its two alike copies", r.outcome === "verified" && claimOf(w)?.replyId === replyId && fb.page.replies.filter((x) => x.id === replyId).length === 2, r);
  check("…its words the mention and the draft", fb.page.replies.find((x) => x.id === replyId)?.text === `${AUTHOR} ${DRAFT}`);
}

console.log("\ntwo schedulers at once over one storage: one claim, one Reply press, one Send press");
{
  const w = scheduled();
  const a = fakeFacebook();
  const b = fakeFacebook();
  turnOn(w);
  const sa = schedulerOver(w, exactSender(a.deps, TEST_CONTRACTS));
  const sb = schedulerOver(w, exactSender(b.deps, TEST_CONTRACTS));
  await sa.tick();
  fanComment(w, COMMENT);
  w.t += EVERY_MS;
  const both = await Promise.all([sa.tick(), sb.tick()]);
  check("one verified, the other busy", both.filter((x) => x.outcome === "verified").length === 1 && both.filter((x) => x.outcome === "busy").length === 1, both);
  check("…one claim, one Reply press and one Send press across both pages", claims(w.sql, OWNER).length === 1 && a.pressedAt(REPLY_AT) + b.pressedAt(REPLY_AT) === 1 && a.pressedAt(SEND_AT) + b.pressedAt(SEND_AT) === 1);
}

// ——— the reply box reading, run as it is against a stand-in for the normal page ———

/** One simple selector: a tag or none, then [attr], [attr="v"] or [attr*="v"]. Anything else is a fault of this file. */
function simple(e: El, s: string): boolean {
  const m = /^([a-z*]*)((?:\[[^\]]+\])*)$/.exec(s);
  if (!m) throw new Error(`a selector this stand-in does not know: ${s}`);
  if (m[1] && m[1] !== "*" && m[1] !== e.tag) return false;
  for (const a of m[2]!.matchAll(/\[([a-z-]+)(?:(\*?=)"([^"]*)")?\]/g)) {
    const v = e.getAttribute(a[1]!);
    if (v === null) return false;
    if (a[2] === "=" && v !== a[3]) return false;
    if (a[2] === "*=" && !v.includes(a[3]!)) return false;
  }
  return true;
}
function matches(e: El, selector: string): boolean {
  return selector.split(",").some((part) => {
    const steps = part.trim().split(/\s+/);
    if (!simple(e, steps.pop()!)) return false;
    let up = e.parentElement;
    while (steps.length) {
      const s = steps.pop()!;
      while (up && !simple(up, s)) up = up.parentElement;
      if (!up) return false;
      up = up.parentElement;
    }
    return true;
  });
}

let band = 0;
type Kid = El | string;
class El {
  tag: string;
  attrs: Record<string, string>;
  kids: Kid[];
  parentElement: El | null = null;
  /** Each element its own band of the screen, so a press at its middle lands on it alone. */
  rect: { left: number; top: number; width: number; height: number };
  style: Record<string, string> = {};
  constructor(tag: string, attrs: Record<string, string>, kids: Kid[]) {
    this.tag = tag;
    this.attrs = attrs;
    this.kids = kids;
    this.rect = { left: 10, top: 10 + 20 * band++, width: 120, height: 16 };
    for (const k of kids) if (k instanceof El) k.parentElement = this;
  }
  get tagName(): string {
    return this.tag.toUpperCase();
  }
  get textContent(): string {
    return this.kids.map((k) => (typeof k === "string" ? k : k.textContent)).join("");
  }
  get innerText(): string {
    return this.textContent;
  }
  get disabled(): boolean {
    return this.tag === "button" && "disabled" in this.attrs;
  }
  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name]! : null;
  }
  closest(selector: string): El | null {
    for (let e: El | null = this; e; e = e.parentElement) if (matches(e, selector)) return e;
    return null;
  }
  contains(o: El | null): boolean {
    for (let e = o; e; e = e.parentElement) if (e === this) return true;
    return false;
  }
  under(): El[] {
    const out: El[] = [];
    for (const k of this.kids) if (k instanceof El) out.push(k, ...k.under());
    return out;
  }
  querySelectorAll(selector: string): El[] {
    return this.under().filter((e) => matches(e, selector));
  }
  getBoundingClientRect() {
    return this.rect;
  }
}
const h = (tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): El => new El(tag, attrs, kids);

const commentRow = (id: string, name: string): El => h("div", { role: "article", "aria-label": `Comment by ${name}` }, h("span", {}, "Sedap betul"), h("a", { href: `${POST_URL}?comment_id=${id}` }, "2h"), h("div", { role: "button" }, "Reply"));
const replyRow = (parent: string, id: string): El => h("div", { role: "article", "aria-label": "Reply by Ben Lee" }, h("a", { href: `${POST_URL}?comment_id=${parent}&reply_comment_id=${id}` }, "1h"), h("div", { role: "button" }, "Reply"));
const textbox = (...kids: Kid[]): El => h("div", { contenteditable: "true", role: "textbox" }, ...kids);
const control = (label: string | null, attrs: Record<string, string> = {}, words = ""): El => h("div", { role: "button", ...(label === null ? {} : { "aria-label": label }), ...attrs }, words);
/** A comment as the normal page was seen to lay it out: its article, then beside it what holds its replies and its reply box. */
const thread = (row: El, ...after: El[]): El => h("div", {}, row, h("div", {}, ...after));
const mid = (e: El) => ({ x: e.rect.left + e.rect.width / 2, y: e.rect.top + e.rect.height / 2 });

/** The composer reading, exactly as the sender sends it, run once over `body`; what it answered, and how often the page was written to. */
function readBox(build: () => { body: El[]; active?: El | null; covered?: El[] }): { said: { ok: boolean; reason?: string; got?: Record<string, unknown> }; writes: number } {
  band = 0;
  const { body, active = null, covered = [] } = build();
  const root = h("html", {}, h("body", {}, ...body));
  const all = [root, ...root.under()];
  let writes = 0;
  const document = new Proxy(
    {
      readyState: "complete",
      activeElement: active,
      querySelectorAll: (s: string) => root.querySelectorAll(s),
      elementFromPoint: (x: number, y: number) => {
        const at = all.filter((e) => x >= e.rect.left && x < e.rect.left + e.rect.width && y >= e.rect.top && y < e.rect.top + e.rect.height);
        const hit = at[at.length - 1] ?? null;
        return hit && covered.includes(hit) ? root : hit;
      },
    },
    { set: () => (writes++, true) },
  );
  const u = new URL(THREAD);
  const window: Record<string, unknown> = {};
  window.top = window;
  const location = Object.freeze({ href: u.href, origin: u.origin, pathname: u.pathname, protocol: u.protocol });
  const getComputedStyle = (e: El) => ({ pointerEvents: "auto", display: "block", visibility: "visible", opacity: "1", ...e.style });
  const raw = new Script(exactComposerScript(COMMENT, AUTHOR_FN)).runInNewContext({ window, location, document, URL, getComputedStyle, innerWidth: 1280, innerHeight: 5000 });
  return { said: JSON.parse(String(raw)), writes };
}

console.log("\nthe reply box reading in the page: the normal layout");
{
  check("the reading is one valid script, written without a backslash", (() => { const s = exactComposerScript(COMMENT, AUTHOR_FN); new Script(s); return !s.includes("\\"); })());
  const made: { send?: El } = {};
  const normal = readBox(() => {
    const ed = textbox();
    const send = control("Send");
    made.send = send;
    return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("form", {}, ed, send)), thread(commentRow(OTHER, "Ben Lee")), h("form", {}, textbox()))], active: ed };
  });
  const g = normal.said.got ?? {};
  check("the reply box beside the comment, focused, empty, one Send: this row's, read as such", normal.said.ok && same(Object.keys(g).sort(), ["author", "focused", "foreign", "stray", "submit", "text", "tied"]) && g.tied === 1 && g.focused === true && g.stray === false && g.foreign === false && g.text === "" && g.author === AUTHOR, normal.said);
  const want = made.send ? mid(made.send) : null;
  check("…its Send control's middle given to press", want !== null && same(g.submit, want), { got: g.submit, want });
  check("…and nothing written to the page", normal.writes === 0);

  const before = readBox(() => {
    const main = textbox();
    return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR)), thread(commentRow(OTHER, "Ben Lee")), h("form", {}, main, control("Send")))], active: main };
  });
  check("before Reply: only the post's own comment box, focused: none is this row's (the keyboard elsewhere)", before.said.ok && before.said.got?.tied === 0 && before.said.got?.stray === true && before.said.got?.submit === "submit-unclear", before.said);

  const prefilled = readBox(() => {
    const ed = textbox(h("a", { href: "https://www.facebook.com/aminah.zul.example" }, AUTHOR), " ");
    return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("form", {}, ed, control("Send"))), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
  });
  check("the box holding the author's name as a mention and a space: read as such, taken as the prefix", prefilled.said.got?.text === `${AUTHOR} ` && prefixOf(String(prefilled.said.got?.text), String(prefilled.said.got?.author)) === `${AUTHOR} `, prefilled.said);

  const withReplies = readBox(() => {
    const ed = textbox();
    return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), replyRow(COMMENT, "600000000001"), replyRow(COMMENT, "600000000002"), h("form", {}, ed, control("Post comment"))), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
  });
  check("replies to this comment beside the box, Send called Post comment: still this row's, Send found", withReplies.said.got?.tied === 1 && typeof withReplies.said.got?.submit === "object", withReplies.said);

  const worded = readBox(() => {
    const ed = textbox();
    return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("form", {}, ed, control(null, {}, "Send"))), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
  });
  check("a Send control called so by its words alone: found", typeof worded.said.got?.submit === "object", worded.said);
}

console.log("\nthe reply box reading in the page: what is not this row's box");
{
  const cases: [string, () => { body: El[]; active?: El | null }, number][] = [
    [
      "the box inside the comment's own article",
      () => {
        const ed = textbox();
        const row = h("div", { role: "article", "aria-label": `Comment by ${AUTHOR}` }, h("a", { href: THREAD }, "2h"), h("div", { role: "button" }, "Reply"), ed);
        return { body: [h("div", {}, thread(row), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
      },
      0,
    ],
    [
      "a reply to another comment beside the box",
      () => {
        const ed = textbox();
        return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), replyRow(OTHER, "600000000003"), h("form", {}, ed)), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
      },
      0,
    ],
    [
      "an article that names no comment beside the box",
      () => {
        const ed = textbox();
        return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("div", { role: "article" }, "an ad"), h("form", {}, ed)), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
      },
      0,
    ],
    [
      "the box inside a reply's article",
      () => {
        const ed = textbox();
        const reply = h("div", { role: "article", "aria-label": "Reply by Ben Lee" }, h("a", { href: `${THREAD}&reply_comment_id=600000000004` }, "1h"), ed);
        return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), reply), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
      },
      0,
    ],
    [
      "two boxes beside the comment",
      () => {
        const ed = textbox();
        return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("form", {}, ed), h("form", {}, textbox())), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
      },
      0,
    ],
    [
      "the post's own box, with another comment on the page",
      () => ({ body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR)), thread(commentRow(OTHER, "Ben Lee")), h("form", {}, textbox()))] }),
      0,
    ],
    [
      "the post's own box on a post with this comment alone: taken as this row's, so the sender refuses before pressing (composer-open)",
      () => ({ body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR)), h("form", {}, textbox()))] }),
      1,
    ],
  ];
  for (const [name, build, tied] of cases) {
    const r = readBox(build);
    check(`${name}: ${tied} of this row's`, r.said.ok && r.said.got?.tied === tied, r.said);
  }
  const elsewhere = readBox(() => {
    const main = textbox();
    return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("form", {}, textbox(), control("Send"))), thread(commentRow(OTHER, "Ben Lee")), h("form", {}, main))], active: main };
  });
  check("this row's box open, the keyboard in the post's box: not focused, stray", elsewhere.said.got?.tied === 1 && elsewhere.said.got?.focused === false && elsewhere.said.got?.stray === true, elsewhere.said);
  const dialog = readBox(() => {
    const ed = textbox();
    return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("div", { role: "dialog" }, h("form", {}, ed, control("Send")))), thread(commentRow(OTHER, "Ben Lee")))], active: ed };
  });
  check("the box in a dialog the comment is not in: foreign", dialog.said.got?.tied === 1 && dialog.said.got?.foreign === true, dialog.said);
}

console.log("\nthe reply box reading in the page: the Send control");
{
  const withControls = (controls: () => El[], covered = false) =>
    readBox(() => {
      const ed = textbox("hi");
      const cs = controls();
      return { body: [h("div", {}, thread(commentRow(COMMENT, AUTHOR), h("form", {}, ed, ...cs)), thread(commentRow(OTHER, "Ben Lee")))], active: ed, covered: covered ? cs : [] };
    }).said.got?.submit;
  const cases: [string, () => El[], string, boolean?][] = [
    ["none", () => [], "submit-unclear"],
    ["two called Send", () => [control("Send"), control("Send")], "submit-unclear"],
    ["one Send and one Post comment", () => [control("Send"), control("Post comment")], "submit-unclear"],
    ["one called send, in another case", () => [control("send")], "submit-unclear"],
    ["one called Comment", () => [control("Comment")], "submit-unclear"],
    ["one marked disabled", () => [control("Send", { "aria-disabled": "true" })], "submit-unusable"],
    ["one not shown", () => { const c = control("Send"); c.style = { display: "none" }; return [c]; }, "submit-unusable"],
    ["one below the view", () => { const c = control("Send"); c.rect = { left: 10, top: 9000, width: 40, height: 16 }; return [c]; }, "submit-offscreen"],
    ["one drawn over", () => [control("Send")], "submit-covered", true],
  ];
  for (const [name, controls, want, covered] of cases) {
    const got = withControls(controls, covered);
    check(`${name}: ${want}`, got === want, got);
  }
  check(`the words a Send control may be called: ${SUBMIT_LABELS.join(", ")}`, same(SUBMIT_LABELS, ["Send", "Post comment"]));
}

console.log("\nbrowserExact itself");
{
  const fb = fakeFacebook();
  const got = await browserExact(fb.deps, "https://www.facebook.com");
  check("it connects to the front tab and enables only Page", "tab" in got && same(fb.methods(), ["Page.enable"]), fb.methods());
  if ("tab" in got) {
    check("it offers exactly these: no key of any kind, nothing to navigate, open, close a tab or set a box", same(Object.keys(got.tab).sort(), ["broken", "close", "evaluate", "insertText", "press", "reload"]), Object.keys(got.tab));
    let threw = false;
    try {
      await got.tab.press(-1, 5);
    } catch {
      threw = true;
    }
    check("a press off the page is refused unsent", threw && fb.inputs() === 0);
    got.tab.close();
    let after = false;
    try {
      await got.tab.evaluate("1");
    } catch {
      after = true;
    }
    check("closed: nothing more is sent", after && fb.methods().length === 1 && got.tab.broken() === "closed");
  }

  // A browser that takes a call and never answers: the call ends in time, and the tab is broken.
  const silent = fakeFacebook();
  const dial = silent.deps.dial;
  let mute = false;
  silent.deps.dial = async (url, onText, onClose) => {
    const w = await dial(url, (t) => (mute ? undefined : onText(t)), onClose);
    return w;
  };
  const g = await browserExact(silent.deps, "https://www.facebook.com", 30);
  if ("tab" in g) {
    mute = true;
    let late = "";
    try {
      await g.tab.press(SEND_AT.x, SEND_AT.y);
    } catch (e) {
      late = (e as Error).message;
    }
    const before = silent.sent.length;
    let again = false;
    try {
      await g.tab.press(SEND_AT.x, SEND_AT.y);
    } catch {
      again = true;
    }
    check("a press whose answer never comes: ends in time, the tab broken", late === "the page did not answer in time" && g.tab.broken() === late, late);
    check("…and a second press is refused unsent", again && silent.sent.length === before);
    check("…only the first mouse event went out", silent.count("Input.dispatchMouseEvent") === 1);
  } else check("connected for the silence test", false, g);

  const stopped = fakeFacebook();
  const ac = new AbortController();
  ac.abort();
  const s = await browserExact({ ...stopped.deps, signal: ac.signal }, "https://www.facebook.com");
  check("told to stop before it began: nothing asked at all", "refused" in s && stopped.fetched.length === 0);
}

console.log("\nevery reason given is one of EXACT_REASONS");
{
  const unknown = [...seenReasons].filter((r) => !(EXACT_REASONS as readonly string[]).includes(r));
  check("none outside the list", unknown.length === 0, unknown);
}

console.log("\nwired narrowly: the sender's importers and browserExact's, read from actual imports");
{
  const SENDER = "worker/lib/facebook-exact-sender";
  const BROWSER = "worker/lib/browser";
  /** Each import in `src` (as file `file`, under src/) that reaches the sender, or browserExact. */
  const offences = (file: string, src: string): string[] => {
    const out: string[] = [];
    for (const m of importsOf(src)) {
      const to = landsAt(file, m.spec);
      if (to === SENDER) out.push(`${file}:${m.line} ${m.form} of the sender`);
      if (to === BROWSER && (m.names.includes("browserExact") || m.names.includes("*"))) out.push(`${file}:${m.line} ${m.form} of browserExact`);
    }
    return out;
  };

  // The reader finds true imports, in every form a module could take one.
  const LIB = "worker/lib/fixture.ts";
  const ROUTE = "worker/routes/fixture.ts";
  const truly: [string, string, string][] = [
    ["a named import", LIB, `import { browserExact } from "./browser.ts";`],
    ["an aliased import among others, over lines", LIB, `import {\n  type BrowserDeps,\n  browserExact as open,\n} from "./browser.ts";`],
    ["a namespace import", LIB, `import * as b from "./browser.ts";`],
    ["a re-export", LIB, `export { browserExact } from "./browser.ts";`],
    ["an export *", LIB, `export * from "./browser.ts";`],
    ["a dynamic import", LIB, `async function f() { const m = await import(\n  "./browser.ts"\n); return m; }`],
    ["the sender, named, from lib", LIB, `import { sendExactReply } from "./facebook-exact-sender.ts";`],
    ["the sender, from a route", ROUTE, `import { sendExactReply } from "../lib/facebook-exact-sender.ts";`],
    ["the sender, for its side effects", LIB, `import "./facebook-exact-sender.ts";`],
    ["the sender, its types only", LIB, `import type { ExactResult } from "./facebook-exact-sender.ts";`],
    ["the sender, by require", LIB, `const s = require("./facebook-exact-sender.ts");`],
    ["the sender, re-exported under another extension", ROUTE, `export * as s from "../lib/facebook-exact-sender.js";`],
    ["the sender, with no extension", LIB, `import { sendExactReply } from "./facebook-exact-sender";`],
    ["after a regular expression holding quotes, and a comment with an apostrophe", LIB, `const re = /["'\`]/g; // it's\nimport { browserExact } from "./browser.ts";`],
    ["after a template with an expression", LIB, "const s = `a ${`b ${1}`} c`;\nimport { browserExact } from './browser.ts';"],
    ["after a default import", LIB, `import x, { browserExact } from "./browser.ts";`],
  ];
  for (const [name, file, src] of truly) {
    let got: string[] = [];
    try {
      got = offences(file, src);
    } catch (e) {
      got = [`threw: ${(e as Error).message}`];
    }
    check(`a true import is caught: ${name}`, got.length === 1 && !got[0]!.startsWith("threw"), got);
  }
  // And only true imports: the names in comments, strings and other modules are not.
  const falsely: [string, string, string][] = [
    ["the names in a line comment", LIB, `// import { browserExact } from "./browser.ts"\nexport const a = 1;`],
    ["the names in a block comment", LIB, `/* lib/facebook-exact-sender.ts uses browserExact\n import { sendExactReply } from "./facebook-exact-sender.ts" */\nexport const a = 1;`],
    ["the names in a string", LIB, `export const s = 'import { browserExact } from "./browser.ts"';`],
    ["the names in a template", LIB, "export const s = `import { sendExactReply } from \"./facebook-exact-sender.ts\"`;"],
    ["the browser imported without browserExact", LIB, `import { browserPeek, type BrowserDeps } from "./browser.ts";`],
    ["the browser imported for its types only", LIB, `import type { ExactTab } from "./browser.ts";`],
    ["browserExact from another module called browser", LIB, `import { browserExact } from "./other/browser.ts";`],
    ["a route's own browser.ts", ROUTE, `import { browserExact } from "./browser.ts";`],
    ["a method called import, and import.meta", LIB, `class A { async import(f: string): Promise<void> {} }\nexport const u = new URL("./x", import.meta.url);`],
  ];
  for (const [name, file, src] of falsely) {
    let got: string[] = [];
    try {
      got = offences(file, src);
    } catch (e) {
      got = [`threw: ${(e as Error).message}`];
    }
    check(`not an import of either: ${name}`, got.length === 0, got);
  }
  let loud = "";
  try {
    importsOf(`const m = await import(name);`);
  } catch (e) {
    loud = (e as Error).message;
  }
  check("an import() of a module not named plainly is an error, never passed over", loud.startsWith("imports:"), loud);

  // Now the real source.
  const root = new URL("../src/", import.meta.url);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(f)).map((f) => f.replaceAll("\\", "/"));
  const text = new Map(files.map((f) => [f, readFileSync(new URL(f, root), "utf8")]));
  const unread: string[] = [];
  const found: string[] = [];
  for (const [f, src] of text) {
    try {
      if (f !== "worker/lib/facebook-exact-sender.ts") found.push(...offences(f, src));
    } catch (e) {
      unread.push(`${f}: ${(e as Error).message}`);
    }
  }
  check(`every one of ${files.length} source files read, none in a form the reader does not know`, files.length > 50 && unread.length === 0, unread);
  const SCHED = "worker/lib/facebook-replies.ts";
  const RUNTIME = "worker/lib/facebook-replies-runtime.ts";
  check(
    "the sender's two importers are the scheduler and the runtime wiring; browserExact is imported by none",
    found.length === 2 && found.some((x) => x.startsWith(`${SCHED}:`) && x.endsWith(" import of the sender")) && found.some((x) => x.startsWith(`${RUNTIME}:`) && x.endsWith(" import of the sender")),
    found,
  );
  const fromSched = importsOf(text.get(SCHED)!).filter((m) => landsAt(SCHED, m.spec) === SENDER);
  check("…the scheduler takes only its fixed reasons (EXACT_REASONS), never exactSender", fromSched.length === 1 && same(fromSched[0]!.names, ["EXACT_REASONS"]), fromSched);
  const fromRuntime = importsOf(text.get(RUNTIME)!).filter((m) => landsAt(RUNTIME, m.spec) === SENDER);
  check("…the runtime takes exactSender, the production EXACT_CONTRACTS and their type, and nothing else", fromRuntime.length === 1 && same(fromRuntime[0]!.names, ["exactSender", "EXACT_CONTRACTS", "ExactContracts"]), fromRuntime);
  const rt = text.get(RUNTIME)!;
  check("…and builds a sender in exactly one place, per send, over fresh deps", (rt.match(/exactSender\(/g) ?? []).length === 1 && /const s = exactSender\(send\(\), exact\);/.test(rt));
  const schedUsers: string[] = [];
  for (const [f, src] of text) for (const m of importsOf(src)) if (landsAt(f, m.spec) === "worker/lib/facebook-replies") schedUsers.push(f);
  check("…the scheduler's one importer is the runtime wiring: no route, tool, routine or job", same(schedUsers, [RUNTIME]), schedUsers);
  const runtimeUsers: string[] = [];
  for (const [f, src] of text) for (const m of importsOf(src)) if (landsAt(f, m.spec) === "worker/lib/facebook-replies-runtime") runtimeUsers.push(f);
  check("…and the runtime's one importer is the object (state.ts): its alarm and the owner's methods", same(runtimeUsers, ["worker/state.ts"]), runtimeUsers);
  // The reader misses nothing a plain one-line match finds of the two modules.
  const missed: string[] = [];
  for (const [f, src] of text) {
    let got: { spec: string }[] = [];
    try {
      got = importsOf(src);
    } catch {
      continue;
    }
    for (const m of src.matchAll(/^\s*(?:import|export)\b[^\n;]*?\bfrom\s+["']([^"']+)["']/gm)) {
      const to = landsAt(f, m[1]!);
      if ((to === SENDER || to === BROWSER) && !got.some((x) => x.spec === m[1])) missed.push(`${f}: ${m[1]}`);
    }
  }
  check("…and the reader found every one-line import of either that a plain match finds", missed.length === 0, missed);

  // The proof for the modules a word search would have flagged: they name the sender or browserExact in their words, and import neither.
  const mention = /facebook-exact-sender|sendExactReply|browserExact/;
  const named = files.filter((f) => f !== "worker/lib/facebook-exact-sender.ts" && f !== "worker/lib/browser.ts" && f !== SCHED && f !== RUNTIME && mention.test(text.get(f)!));
  check("the modules that only mention them, besides the scheduler, are the coordinator and the link reader", same(named.sort(), ["worker/lib/facebook-autoreply.ts", "worker/lib/facebook-notification-proof.ts"]), named);
  for (const f of named) {
    const got = importsOf(text.get(f)!);
    const specs = got.map((m) => landsAt(f, m.spec));
    console.log(`       ${f} imports: ${specs.join(", ")}`);
    check(`${f} names them only in words: imports neither the sender nor the browser`, offences(f, text.get(f)!).length === 0 && !specs.includes(SENDER) && !specs.includes(BROWSER), specs);
  }
  // Every module that does import the browser, and what it takes from it.
  const users: string[] = [];
  for (const [f, src] of text) {
    if (f === "worker/lib/facebook-exact-sender.ts") continue;
    for (const m of importsOf(src)) if (landsAt(f, m.spec) === BROWSER) users.push(`${f}: ${m.names.join(" ")}`);
  }
  for (const u of users) console.log(`       ${u}`);
  check("the browser's other importers (named above) take browserPeek and others, never browserExact", users.length > 0 && users.every((u) => !/\bbrowserExact\b|\*/.test(u.split(": ")[1]!)), users);

  const self = text.get("worker/lib/facebook-exact-sender.ts")!;
  check("the sender has no fetch, navigation, tab opening, console, key press or box accepting", !/fetch\(|Page\.navigate|Target\.|json\/new|console\.|accept: true|hold\(|dispatchKeyEvent|\.enter\(/.test(self));
  const own = importsOf(self);
  check(
    "it imports only the coordinator's port and draft reading, the browser, the targets reading, the link reader and the handled IDs: no Sql, no ledger",
    same(own.map((m) => m.spec).sort(), ["./browser.ts", "./facebook-autoreply.ts", "./facebook-notification-proof.ts", "./facebook-targets.ts", "./handled.ts"]),
    own,
  );
  check("…and from the coordinator no claim, ledger or state", same(own.find((m) => m.spec === "./facebook-autoreply.ts")?.names, ["CANDIDATES_MAX", "DRAFT_MAX", "readDraft", "Ready", "SendPort"]), own);
  check("…and from the browser only browserExact and two types", same(own.find((m) => m.spec === "./browser.ts")?.names, ["browserExact", "BrowserDeps", "ExactTab"]), own);
  const br = text.get("worker/lib/browser.ts")!;
  const part = br.slice(br.indexOf("export async function browserExact"), br.indexOf("/** One tab, for the length of one call. */"));
  check("browserExact never presses a key, accepts a box, navigates, opens or closes a tab, or sets a box by script", part.length > 500 && !/dispatchKeyEvent|KEYS|accept: true|Page\.navigate|json\/new|json\/close|Target\.|hold\(|select\(/.test(part));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
