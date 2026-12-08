// The Facebook comment-row structure diagnostic (src/worker/lib/facebook-targets.ts):
// TARGETS_SCRIPT itself, run in a vm against a small stand-in for a page; what readAnswer()
// takes from a page; and all that is asked of a (fake) Chrome. Nothing here reaches a network.
//
//   node test/facebook-targets.test.ts
import { Script } from "node:vm";
import { browserPeek, type BrowserDeps, type Wire } from "../src/worker/lib/browser.ts";
import { facebookRouting, facebookTargets, FB_ORIGIN, readAnswer, readRoutingAnswer, ROUTING_SCRIPT, TARGETS_SCRIPT } from "../src/worker/lib/facebook-targets.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 300) : "");
  }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// --- a stand-in for a page: only what TARGETS_SCRIPT asks of one ---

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

/** A list of those, each a chain of ancestors then the element itself. */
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

type Kid = El | string;
class El {
  tag: string;
  attrs: Record<string, string>;
  kids: Kid[];
  parentElement: El | null = null;
  constructor(tag: string, attrs: Record<string, string>, kids: Kid[]) {
    this.tag = tag;
    this.attrs = attrs;
    this.kids = kids;
    for (const k of kids) if (k instanceof El) k.parentElement = this;
  }
  get tagName(): string {
    return this.tag.toUpperCase();
  }
  get textContent(): string {
    return this.kids.map((k) => (typeof k === "string" ? k : k.textContent)).join("");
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
  under(): El[] {
    const out: El[] = [];
    for (const k of this.kids) if (k instanceof El) out.push(k, ...k.under());
    return out;
  }
  querySelectorAll(selector: string): El[] {
    return this.under().filter((e) => matches(e, selector));
  }
  getBoundingClientRect(): { width: number; height: number } {
    return { width: 40, height: 16 };
  }
}
const h = (tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): El => new El(tag, attrs, kids);

const WORDS = "Sedap betul nasi lemak ni";
const AUTHOR = "Comment by Aminah Zul";
const link = (href: string): El => h("a", { href }, "2h");
const reply = (): El => h("div", { role: "button" }, "Reply");
const row = (label: string, ...kids: Kid[]): El => h("div", { role: "article", "aria-label": label }, ...kids);
const comment = (id: string): string => `/kedai/posts/77?comment_id=${id}`;
const good = (id: string): El => row(AUTHOR, h("span", {}, WORDS), link(comment(id)), reply());

const POST = `${FB_ORIGIN}/kedai/posts/77`;
const BLOB = `blob:${FB_ORIGIN}/3f1c2a9e-7b64-4d0a-9c1e-5a2b8d7e6f01`;

/** TARGETS_SCRIPT, as it is, run once at `url` over `kids`. `touched`: how many times the document was asked anything. */
function page(url: string, kids: Kid[], framed = false): { said: unknown; touched: number; writes: number } {
  let touched = 0;
  let writes = 0;
  const root = h("html", {}, h("body", {}, ...kids));
  const document = new Proxy(
    { readyState: "complete", querySelectorAll: (s: string) => root.querySelectorAll(s) },
    {
      get: (t, k) => (touched++, Reflect.get(t, k)),
      set: () => (writes++, true),
    },
  );
  const u = new URL(url);
  const window: Record<string, unknown> = {};
  window.top = framed ? {} : window;
  const location = Object.freeze({ href: u.href, origin: u.origin, pathname: u.pathname, protocol: u.protocol });
  const getComputedStyle = () => ({ pointerEvents: "auto", display: "block", visibility: "visible", opacity: "1" });
  const said: unknown = new Script(TARGETS_SCRIPT).runInNewContext({ window, location, document, URL, getComputedStyle });
  return { said, touched, writes };
}
const stop = (reason: string): string => JSON.stringify({ v: 1, ok: false, reason });

console.log("the script in the page: rows that have the shape");
{
  const p = page(POST, [good("100001"), good("100002"), h("div", { role: "article", "aria-label": " " }, link(comment("100003")), reply()), h("p", {}, WORDS)]);
  check("two rows of the shape: both structured, an unlabelled one not a candidate", p.said === '{"v":1,"ok":true,"candidates":2,"structured":2,"rejected":{}}', p.said);
  check("the page was read, and nothing written to it", p.touched > 0 && p.writes === 0, p);
  check("no number, name or word of the page in the answer", typeof p.said === "string" && !/10000\d|Aminah|Sedap|kedai|comment_id/.test(p.said), p.said);
  check("and readAnswer takes it", same(readAnswer(p.said), { candidates: 2, structured: 2, unsupported: {} }), readAnswer(p.said));
}

console.log("\nthe script in the page: refused before anything is read");
{
  for (const at of ["https://m.facebook.com/kedai/posts/77", "https://www.facebook.com.evil.example/kedai/posts/77", "http://www.facebook.com/kedai/posts/77"]) {
    const p = page(at, [good("100001")]);
    check(`off the origin (${new URL(at).origin}): refused, the document never asked`, p.said === stop("off-origin") && p.touched === 0, p);
  }
  // A blob: address made by a page of the origin: URL gives it that origin, and it is not a document loaded from it.
  check("the stand-in's blob: address does carry the origin, as a browser's does", new URL(BLOB).origin === FB_ORIGIN && new URL(BLOB).protocol === "blob:");
  const blob = page(BLOB, [good("100001")]);
  check("a blob: address of the origin: refused, the document never asked", blob.said === stop("off-origin") && blob.touched === 0, blob);
  const framed = page(POST, [good("100001")], true);
  check("inside a frame: refused, the document never asked", framed.said === stop("not-top-frame") && framed.touched === 0, framed);
  for (const path of ["/login", "/login/device-based/regular/", "/login.php", "/checkpoint/1501092823525282", "/Two_Step_Verification/x"]) {
    const p = page(`${FB_ORIGIN}${path}`, [good("100001")]);
    check(`where it asks who you are (${path}): refused, the document never asked`, p.said === stop("auth-or-checkpoint") && p.touched === 0, p);
  }
  const box = page(POST, [h("form", {}, h("input", { type: "password" })), good("100001")]);
  check("a password box on an ordinary address: refused, no row judged", box.said === stop("auth-or-checkpoint"), box.said);
  const form = page(POST, [h("form", { action: "https://www.facebook.com/login/?next=x" }), good("100001")]);
  check("a login form on an ordinary address: the same", form.said === stop("auth-or-checkpoint"), form.said);
  check("/loginx is not such an address", page(`${FB_ORIGIN}/loginx`, [good("100001")]).said === '{"v":1,"ok":true,"candidates":1,"structured":1,"rejected":{}}');
}

console.log("\nthe script in the page: rows turned away");
{
  const nested = page(POST, [row(AUTHOR, link(comment("100001")), reply(), row("Reply by Badrul", link(comment("100002")), reply()))]);
  check("a row inside a row: neither is structured", nested.said === '{"v":1,"ok":true,"candidates":2,"structured":0,"rejected":{"contains-nested":1,"nested":1}}', nested.said);

  // 100001 is named again by a reply's row, itself turned away; 100002 by two rows of the shape; 100003 by one alone.
  const replyRow = row("Reply by Badrul", link(`${comment("100001")}&reply_comment_id=100009`), reply());
  const dup = page(POST, [good("100001"), replyRow, good("100002"), good("100002"), good("100003")]);
  check("a number named twice, by a rejected row too: only the row named once is structured", dup.said === '{"v":1,"ok":true,"candidates":5,"structured":1,"rejected":{"reply-row":1,"duplicate-comment-id":3}}', dup.said);
  check("and its counts are taken", same(readAnswer(dup.said), { candidates: 5, structured: 1, unsupported: { "reply-row": 1, "duplicate-comment-id": 3 } }), readAnswer(dup.said));

  const parent = page(POST, [good("100001"), row("Reply by Badrul", link("/kedai/posts/77?reply_comment_id=100001"), reply())]);
  check("a comment its open reply names as parent: not structured", parent.said === '{"v":1,"ok":true,"candidates":2,"structured":0,"rejected":{"reply-row":1,"duplicate-comment-id":1}}', parent.said);

  const zeros = page(POST, [good("100001"), row(AUTHOR, link(comment("000100001")), reply())]);
  check("the same number written with zeros before it: counted as the same", zeros.said === '{"v":1,"ok":true,"candidates":2,"structured":0,"rejected":{"malformed-comment-id":1,"duplicate-comment-id":1}}', zeros.said);

  const two = page(POST, [row(AUTHOR, link(comment("100001")), link(comment("100002")), reply()), row(AUTHOR, link(comment("100003")), link(comment("100003")), reply())]);
  check("two numbers in one row, or one number twice: ambiguous, not chosen between", two.said === '{"v":1,"ok":true,"candidates":2,"structured":0,"rejected":{"ambiguous-comment-id":1,"multiple-comment-links":1}}', two.said);

  const controls = page(POST, [
    row(AUTHOR, link(comment("100001"))),
    row(AUTHOR, link(comment("100002")), reply(), reply()),
    row(AUTHOR, link(comment("100003")), h("a", { href: "/kedai" }, "Reply")),
    row(AUTHOR, link(comment("100004")), h("button", { disabled: "" }, "Reply")),
    row(AUTHOR, link(comment("100005")), h("div", { "aria-hidden": "true" }, reply())),
    row(AUTHOR, link("https://m.facebook.com/kedai/posts/77?comment_id=100006"), reply()),
    row(AUTHOR, h("a", { href: "/kedai" }, "Aminah"), reply()),
  ]);
  check(
    "no Reply, two, a link called Reply, a disabled one, a hidden one, a link elsewhere, no comment link: each its own reason",
    controls.said === '{"v":1,"ok":true,"candidates":7,"structured":0,"rejected":{"no-reply-control":1,"multiple-reply-controls":1,"unclear-reply-control":1,"disabled-reply-control":1,"hidden-reply-control":1,"off-origin-link":1,"no-comment-link":1}}',
    controls.said,
  );
  check("too many candidate rows: none judged", page(POST, Array.from({ length: 201 }, (_, i) => good(String(100001 + i)))).said === stop("too-many-candidates"));
}

console.log("\nwhat is taken from a page's answer");
{
  const SECRET = "Aminah Zul said: jumpa di 12 Jalan Bukit";
  const unreadable = { refused: "unreadable" };
  const ok = (o: Record<string, unknown>): string => JSON.stringify({ v: 1, ok: true, candidates: 3, structured: 1, rejected: { nested: 2 }, ...o });
  const taken = readAnswer(ok({}));
  check("counts that add up: taken, under this file's names only", same(taken, { candidates: 3, structured: 1, unsupported: { nested: 2 } }) && Object.keys(taken).join() === "candidates,structured,unsupported", taken);
  check("counts that do not add up", same(readAnswer(ok({ structured: 2 })), unreadable) && same(readAnswer(ok({ rejected: {} })), unreadable) && same(readAnswer(ok({ candidates: 4 })), unreadable));
  check("more structured than candidates, or more rows than are ever judged", same(readAnswer(ok({ candidates: 1, structured: 2, rejected: {} })), unreadable) && same(readAnswer(ok({ candidates: 201, structured: 201, rejected: {} })), unreadable));
  check("a count that is not a whole number from 1 up", [0, -1, 1.5, "2", null, true].every((n) => same(readAnswer(ok({ structured: 3, rejected: { nested: n } })), unreadable)));
  check("a count that is not a number", same(readAnswer(ok({ candidates: "3" })), unreadable) && same(readAnswer(ok({ structured: null })), unreadable));
  check("rejected that is not a plain set of counts", [null, [], "nested", 2].every((r) => same(readAnswer(ok({ rejected: r })), unreadable)));

  const leaks = [
    ok({ url: `${POST}?comment_id=100001` }),
    ok({ rejected: { nested: 1, [SECRET]: 1 } }),
    ok({ rejected: { nested: 2, note: SECRET } }),
    JSON.stringify({ v: 1, ok: false, reason: SECRET }),
    JSON.stringify({ v: 1, ok: false, reason: "page-error", detail: SECRET }),
    JSON.stringify({ v: 2, ok: true, candidates: 0, structured: 0, rejected: {} }),
    JSON.stringify([SECRET]),
    JSON.stringify(SECRET),
    SECRET,
    "",
  ];
  const out = leaks.map((l) => readAnswer(l));
  check("anything more than the fixed shape: unreadable, whole", out.every((o) => same(o, unreadable)), out);
  check("and none of the page's words pass", !/Aminah|Jalan|100001|kedai/.test(JSON.stringify(out)));
  check("not a string, or too long to be an honest answer", [undefined, null, 7, {}, { v: 1, ok: true, candidates: 0, structured: 0, rejected: {} }].every((v) => same(readAnswer(v), unreadable)) && same(readAnswer(ok({}) + " ".repeat(2048)), unreadable));

  check("the page's own refusals are taken by name", ["not-top-frame", "off-origin", "auth-or-checkpoint", "page-loading", "too-many-candidates", "too-many-links", "navigated", "page-error"].every((r) => same(readAnswer(stop(r)), { refused: r })));
  check("a page cannot speak for the browser", ["browser-unreachable", "no-tab", "no-answer", "unreadable"].every((r) => same(readAnswer(stop(r)), unreadable)));
  check("no rows at all is an answer", same(readAnswer('{"v":1,"ok":true,"candidates":0,"structured":0,"rejected":{}}'), { candidates: 0, structured: 0, unsupported: {} }));
}

// --- a Chrome that is not one: what was asked of it, in order ---

function chrome(front: string, answer: (expression: string) => unknown) {
  const trace: string[] = [];
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const deps: BrowserDeps = {
    base: "http://127.0.0.1:9222/",
    fetch: async (url, init) => {
      trace.push(`${init?.method ?? "GET"} ${url}`);
      return { ok: true, status: 200, text: async () => JSON.stringify([{ type: "page", id: "A", url: front, webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/A" }, { type: "page", id: "B", url: POST, webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/B" }]) };
    },
    dial: async (url, onText) => {
      trace.push(`dial ${url}`);
      return {
        send: (text) => {
          const m = JSON.parse(text) as { id: number; method: string; params: Record<string, unknown> };
          trace.push(`send ${m.method}`);
          sent.push({ method: m.method, params: m.params });
          const value = answer(String(m.params.expression));
          queueMicrotask(() => onText(JSON.stringify({ id: m.id, result: { result: { type: typeof value, value } } })));
        },
        close: () => void trace.push("close"),
      };
    },
    sleep: async () => void trace.push("sleep"),
  };
  return { deps, trace, sent };
}
const ONCE = ["GET http://127.0.0.1:9222/json/list", "dial ws://127.0.0.1:9222/devtools/page/A", "send Runtime.evaluate", "close"];

console.log("\nall that is asked of the browser");
{
  // The page answers by running what it was sent, so this is the script as shipped, end to end.
  const c = chrome(POST, (expression) => new Script(expression).runInNewContext({ ...sandbox([good("100001"), good("100001"), good("100002")]) }));
  const report = await facebookTargets(c.deps);
  check("on the origin: the list once, one connection, one evaluation, hung up", same(c.trace, ONCE), c.trace);
  const p = c.sent[0]?.params ?? {};
  check("the evaluation is the script, by value, with no gesture and nothing awaited", c.sent.length === 1 && p.expression === TARGETS_SCRIPT && p.returnByValue === true && p.awaitPromise === false && p.userGesture === false && p.silent === true && Object.keys(p).length === 5, p);
  check("nothing that writes: no PUT, no open, close or navigation", c.trace.every((t) => !/PUT|POST|\/json\/(new|close|activate)|Page\.|Input\.|Target\./.test(t)), c.trace);
  check("the counts come back", report.read === true && report.candidates === 3 && report.structured === 1 && same(report.unsupported, { "duplicate-comment-id": 2 }), report);
  check("nothing is called a timestamp, the owner's post, or fit to reply to", report.timestamps === "unverified" && report.ownPost === "unverified" && report.eligibleForPosting === 0 && report.origin === FB_ORIGIN, report);
  check("no number, name or word of the page in the report", !/10000\d|Aminah|Sedap|kedai|comment_id/.test(JSON.stringify(report)), report);

  for (const at of ["https://m.facebook.com/kedai/posts/77", "https://www.facebook.com.evil.example/", "about:blank", BLOB, "http://www.facebook.com/kedai/posts/77", "not an address"]) {
    const off = chrome(at, () => "never");
    const r = await facebookTargets(off.deps);
    check(`the front tab elsewhere (${at}): no connection, though one behind it is on the origin`, same(off.trace, ["GET http://127.0.0.1:9222/json/list"]) && off.sent.length === 0 && r.read === false && r.side === "browser" && r.unsupported === "off-origin" && r.eligibleForPosting === 0, [off.trace, r]);
  }

  const words = chrome(POST, () => "Aminah Zul: jumpa di 12 Jalan Bukit");
  const said = await facebookTargets(words.deps);
  check("a page that answers words of its own: unreadable, none passed on, still asked once", said.read === false && said.side === "page" && said.unsupported === "unreadable" && !/Aminah|Jalan/.test(JSON.stringify(said)) && same(words.trace, ONCE), [said, words.trace]);

  const object = chrome(POST, () => ({ ok: true }));
  const none = await facebookTargets(object.deps);
  check("an answer that is not a string: the browser's side, no answer", none.read === false && none.side === "browser" && none.unsupported === "no-answer" && same(object.trace, ONCE), [none, object.trace]);

  const moved = chrome(POST, (expression) => new Script(expression).runInNewContext({ ...sandbox([good("100001")], `${FB_ORIGIN}/login/`) }));
  const gone = await facebookTargets(moved.deps);
  check("a tab that moved to the login page after it was listed: the page's own refusal", gone.read === false && gone.side === "page" && gone.unsupported === "auth-or-checkpoint", gone);

  const toBlob = chrome(POST, (expression) => new Script(expression).runInNewContext({ ...sandbox([good("100001")], BLOB) }));
  const pseudo = await facebookTargets(toBlob.deps);
  check("a tab that moved to a blob: address of the origin after it was listed: the page's own refusal", pseudo.read === false && pseudo.side === "page" && pseudo.unsupported === "off-origin" && same(toBlob.trace, ONCE), [pseudo, toBlob.trace]);

  const stopped = chrome(POST, () => "never");
  const r = await facebookTargets({ ...stopped.deps, signal: AbortSignal.abort() });
  check("told to stop before it began: nothing asked, not even the list", stopped.trace.length === 0 && r.read === false && r.side === "browser" && r.unsupported === "no-answer", [stopped.trace, r]);
}

// --- browserPeek itself, over a wire scripted frame by frame ---

type Frames = { text: (t: string) => void; hangUp: (why: string) => void };
/**
 * A debugging port listing one tab (`tab` over the usual one), and a dial that is `dial`'s to script. `trace`: all
 * that was asked, in order. Nothing answers unless the case says so.
 */
function port(o: { base?: string; tab?: Record<string, unknown>; onSend?: (f: Frames, text: string) => void; dial?: (f: Frames, wire: Wire) => Promise<Wire>; signal?: AbortSignal } = {}) {
  const trace: string[] = [];
  const base = o.base ?? "http://127.0.0.1:9222";
  const tab = { type: "page", id: "A", title: "Kedai | Facebook", url: POST, webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/A", ...o.tab };
  const deps: BrowserDeps = {
    base,
    fetch: async (url, init) => {
      trace.push(`${init?.method ?? "GET"} ${url}`);
      return { ok: true, status: 200, text: async () => JSON.stringify([tab]) };
    },
    dial: (url, onText, onClose) => {
      trace.push(`dial ${url}`);
      const f: Frames = { text: onText, hangUp: onClose };
      const wire: Wire = {
        send: (text) => {
          trace.push(`send ${(JSON.parse(text) as { method: string }).method}`);
          o.onSend?.(f, text);
        },
        close: () => void trace.push("close"),
      };
      return o.dial ? o.dial(f, wire) : Promise.resolve(wire);
    },
    sleep: async () => void trace.push("sleep"),
    ...(o.signal ? { signal: o.signal } : {}),
  };
  return { deps, trace };
}
const LIST = "GET http://127.0.0.1:9222/json/list";
const DIAL = "dial ws://127.0.0.1:9222/devtools/page/A";
const answered = (value: unknown, id: unknown = 1): string => JSON.stringify({ id, result: { result: { type: typeof value, value } } });
const later = (f: () => void): void => void setTimeout(f, 0);
/** Waits, a turn at a time, until `cond` holds; gives up rather than hang. */
async function until(cond: () => boolean): Promise<boolean> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 1));
  return cond();
}
const turns = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const NO_ANSWER = { refused: "no-answer" };
const UNREACHABLE = { refused: "browser-unreachable" };

console.log("\nbrowserPeek: which tab, by its address alone");
{
  // Whatever a tab calls itself, only its address counts: a title is the page's to choose.
  const outs: unknown[] = [];
  for (const title of ["Kedai | Facebook", "", "Log in to Facebook", "about:blank", "https://evil.example.net/"]) {
    const p = port({ tab: { title }, onSend: (f) => later(() => f.text(answered("yes"))) });
    outs.push([await browserPeek(p.deps, FB_ORIGIN, "1"), p.trace]);
  }
  check("on the origin under any title: read the same, asked the same", outs.every((o) => same(o, [{ value: "yes" }, [LIST, DIAL, "send Runtime.evaluate", "close"]])), outs);
  const named = port({ tab: { title: "Kedai | Facebook", url: "https://evil.example.net/kedai" }, onSend: (f) => later(() => f.text(answered("yes"))) });
  check("elsewhere, titled as Facebook: off the origin, no connection", same(await browserPeek(named.deps, FB_ORIGIN, "1"), { refused: "off-origin" }) && same(named.trace, [LIST]), named.trace);
  const blob = port({ tab: { url: BLOB } });
  check("a blob: address of the origin: off the origin, no connection", same(await browserPeek(blob.deps, FB_ORIGIN, "1"), { refused: "off-origin" }) && same(blob.trace, [LIST]), blob.trace);
  for (const url of [`blob:${FB_ORIGIN}/`, `filesystem:${FB_ORIGIN}/temporary/x`, `view-source:${POST}`, `http://www.facebook.com/kedai`, `https://www.facebook.com:8443/kedai`, `https://www.facebook.com@evil.example.net/kedai`, ""]) {
    const p = port({ tab: { url } });
    check(`not an https document of the origin (${url || "no address"}): no connection`, same(await browserPeek(p.deps, FB_ORIGIN, "1"), { refused: "off-origin" }) && same(p.trace, [LIST]), p.trace);
  }
}

console.log("\nbrowserPeek: the debugger address is the port asked, at this tab, or nothing is dialled");
{
  const refusedAt = async (base: string, ws: string, id = "A"): Promise<boolean> => {
    const p = port({ base, tab: { id, webSocketDebuggerUrl: ws }, onSend: (f) => later(() => f.text(answered("yes"))) });
    const r = await browserPeek(p.deps, FB_ORIGIN, "1");
    return same(r, UNREACHABLE) && p.trace.length === 1 && p.trace.every((t) => !t.startsWith("dial"));
  };
  const dialledAt = async (base: string, ws: string, as: string): Promise<boolean> => {
    const p = port({ base, tab: { webSocketDebuggerUrl: ws }, onSend: (f) => later(() => f.text(answered("yes"))) });
    const r = await browserPeek(p.deps, FB_ORIGIN, "1");
    return same(r, { value: "yes" }) && p.trace[1] === `dial ${as}` && p.trace.filter((t) => t.startsWith("dial")).length === 1;
  };
  const H = "http://127.0.0.1:9222";
  check("http pairs with ws, on the same host and port", await dialledAt(H, "ws://127.0.0.1:9222/devtools/page/A", "ws://127.0.0.1:9222/devtools/page/A"));
  check("https pairs with wss", await dialledAt("https://chrome.example:9222/", "wss://chrome.example:9222/devtools/page/A", "wss://chrome.example:9222/devtools/page/A"));
  check("http with wss: the wrong scheme", await refusedAt(H, "wss://127.0.0.1:9222/devtools/page/A"));
  check("https with ws: the wrong scheme", await refusedAt("https://chrome.example:9222", "ws://chrome.example:9222/devtools/page/A"));
  check("an address that is not a WebSocket's at all", (await refusedAt(H, "http://127.0.0.1:9222/devtools/page/A")) && (await refusedAt(H, "javascript:0")) && (await refusedAt(H, "")));
  check("a base that is not http or https", (await refusedAt("ws://127.0.0.1:9222", "ws://127.0.0.1:9222/devtools/page/A")) && (await refusedAt("ftp://127.0.0.1:9222", "ws://127.0.0.1:9222/devtools/page/A")));
  check("the port left out: its scheme's default, not the one asked", (await refusedAt(H, "ws://127.0.0.1/devtools/page/A")) && (await refusedAt("https://chrome.example:9222", "wss://chrome.example/devtools/page/A")));
  check("both on their defaults but across schemes: 80 is not 443", (await refusedAt("http://127.0.0.1", "wss://127.0.0.1/devtools/page/A")) && (await refusedAt("https://chrome.example", "ws://chrome.example/devtools/page/A")));
  check("a default port written out is the same port", (await dialledAt("http://127.0.0.1", "ws://127.0.0.1:80/devtools/page/A", "ws://127.0.0.1/devtools/page/A")) && (await dialledAt("https://chrome.example", "wss://chrome.example:443/devtools/page/A", "wss://chrome.example/devtools/page/A")));
  check("another port, or the other scheme's default", (await refusedAt(H, "ws://127.0.0.1:9223/devtools/page/A")) && (await refusedAt("http://127.0.0.1", "ws://127.0.0.1:443/devtools/page/A")));
  check("another host, even one that names the same machine", (await refusedAt(H, "ws://localhost:9222/devtools/page/A")) && (await refusedAt(H, "ws://203.0.113.9:9222/devtools/page/A")) && (await refusedAt(H, "ws://127.0.0.1.evil.example:9222/devtools/page/A")));
  check("another tab's address, or the browser's own", (await refusedAt(H, "ws://127.0.0.1:9222/devtools/page/B")) && (await refusedAt(H, "ws://127.0.0.1:9222/devtools/browser/A")) && (await refusedAt(H, "ws://127.0.0.1:9222/devtools/page/A/x")) && (await refusedAt(H, "ws://127.0.0.1:9222/devtools/page/")));
  check("a name and password, a query or a fragment in it", (await refusedAt(H, "ws://u:p@127.0.0.1:9222/devtools/page/A")) && (await refusedAt(H, "ws://127.0.0.1:9222/devtools/page/A?x=1")) && (await refusedAt(H, "ws://127.0.0.1:9222/devtools/page/A#x")));
  check("an id that is not one", (await refusedAt(H, "ws://127.0.0.1:9222/devtools/page/..%2Fbrowser", "..%2Fbrowser")) && (await refusedAt(H, "ws://127.0.0.1:9222/devtools/page/", "")));
}

console.log("\nbrowserPeek: stopped, late, refused, and what else a browser says");
{
  // Told to stop while still connecting: answered at once, and the connection that comes afterwards is hung up unused.
  {
    const stop = new AbortController();
    let connect: (() => void) | undefined;
    const p = port({ signal: stop.signal, dial: (_f, wire) => new Promise((resolve) => (connect = () => resolve(wire))), onSend: (f) => later(() => f.text(answered("yes"))) });
    let out: unknown;
    const done = browserPeek(p.deps, FB_ORIGIN, "1").then((r) => (out = r));
    check("(the connection is being made)", (await until(() => connect !== undefined)) && out === undefined && same(p.trace, [LIST, DIAL]), p.trace);
    stop.abort();
    await done;
    check("stopped while connecting: no answer, at once, nothing sent", same(out, NO_ANSWER) && same(p.trace, [LIST, DIAL]), [out, p.trace]);
    connect?.();
    await turns();
    check("the connection made afterwards: hung up, nothing sent on it", same(p.trace, [LIST, DIAL, "close"]), p.trace);
  }
  // The same, when the wait ran out instead.
  {
    let connect: (() => void) | undefined;
    const p = port({ dial: (_f, wire) => new Promise((resolve) => (connect = () => resolve(wire))), onSend: (f) => later(() => f.text(answered("yes"))) });
    const out = await browserPeek(p.deps, FB_ORIGIN, "1", 15);
    check("a connection not made in time: no answer, nothing sent", same(out, NO_ANSWER) && same(p.trace, [LIST, DIAL]), [out, p.trace]);
    connect?.();
    await turns();
    check("made afterwards: hung up, nothing sent on it", same(p.trace, [LIST, DIAL, "close"]), p.trace);
  }
  {
    const stop = new AbortController();
    const p = port({ signal: stop.signal, onSend: () => later(() => stop.abort()) });
    const out = await browserPeek(p.deps, FB_ORIGIN, "1");
    check("stopped while waiting for the answer: no answer, hung up, asked once", same(out, NO_ANSWER) && same(p.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), [out, p.trace]);
  }
  {
    const stop = new AbortController();
    const p = port({ signal: stop.signal });
    const fetch = p.deps.fetch;
    p.deps.fetch = async (url, init) => {
      const r = await fetch(url, init);
      stop.abort();
      return r;
    };
    const out = await browserPeek(p.deps, FB_ORIGIN, "1");
    check("stopped between the list and the connection: none is made", same(out, NO_ANSWER) && same(p.trace, [LIST]), [out, p.trace]);
  }
  {
    let frames: Frames | undefined;
    const p = port({ onSend: (f) => void (frames = f) });
    const began = Date.now();
    const out = await browserPeek(p.deps, FB_ORIGIN, "1", 15);
    check("a page that answers nothing: given up in the time allowed, hung up, asked once, nothing asked again", same(out, NO_ANSWER) && Date.now() - began < 2000 && same(p.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), [out, p.trace]);
    frames?.text(answered("too late"));
    frames?.hangUp("the connection closed");
    await turns();
    check("its answer afterwards changes nothing, and nothing more is asked", same(out, NO_ANSWER) && same(p.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), [out, p.trace]);
  }

  const SECRET = "Aminah Zul said: jumpa di 12 Jalan Bukit";
  const refusals: [string, unknown][] = [
    ["the browser refusing it (a CDP error)", { id: 1, error: { code: -32000, message: SECRET } }],
    ["an error beside a result", { id: 1, error: { message: SECRET }, result: { result: { type: "string", value: SECRET } } }],
    ["the script throwing", { id: 1, result: { result: { type: "string", value: SECRET }, exceptionDetails: { text: SECRET } } }],
    ["an answer not given by value", { id: 1, result: { result: { type: "object", objectId: "1", description: SECRET } } }],
    ["a string in name only", { id: 1, result: { result: { type: "string", value: 7 } } }],
    ["a number", { id: 1, result: { result: { type: "number", value: 7 } } }],
    ["no result at all", { id: 1 }],
  ];
  for (const [what, frame] of refusals) {
    const p = port({ onSend: (f) => later(() => f.text(JSON.stringify(frame))) });
    const out = await browserPeek(p.deps, FB_ORIGIN, "1");
    check(`${what}: no answer, none of its words, asked once, hung up`, same(out, NO_ANSWER) && !/Aminah|Jalan/.test(JSON.stringify(out)) && same(p.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), [out, p.trace]);
  }
  {
    const p = port({ onSend: (f) => later(() => f.hangUp("the connection closed")) });
    check("the browser hanging up instead of answering: no answer", same(await browserPeek(p.deps, FB_ORIGIN, "1"), NO_ANSWER) && same(p.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), p.trace);
    const none = port({ dial: () => Promise.reject(new Error(SECRET)) });
    const out = await browserPeek(none.deps, FB_ORIGIN, "1");
    check("a connection the browser would not take: no answer, none of its words", same(out, NO_ANSWER) && same(none.trace, [LIST, DIAL]), [out, none.trace]);
    const deaf = port({ onSend: () => { throw new Error(SECRET); } });
    check("a connection that would not carry it: no answer, hung up", same(await browserPeek(deaf.deps, FB_ORIGIN, "1"), NO_ANSWER) && same(deaf.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), deaf.trace);
  }

  // Everything a browser may say that is not the answer to the one thing asked: passed over, and never answered.
  const unrelated = [
    "not JSON at all",
    "",
    "null",
    "7",
    "[]",
    JSON.stringify({ method: "Page.javascriptDialogOpening", params: { message: SECRET, type: "alert" } }),
    JSON.stringify({ method: "Runtime.consoleAPICalled", params: { args: [{ type: "string", value: SECRET }] } }),
    JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: "S" } }),
    answered(SECRET, 2),
    answered(SECRET, 0),
    answered(SECRET, "1"),
    answered(SECRET, null),
    JSON.stringify({ id: 2, error: { message: SECRET } }),
    JSON.stringify({ result: { result: { type: "string", value: SECRET } } }),
  ];
  {
    const p = port({ onSend: (f) => later(() => { for (const u of unrelated) f.text(u); f.text(answered("mine")); f.text(answered(SECRET)); }) });
    const out = await browserPeek(p.deps, FB_ORIGIN, "1");
    check("frames that are not its answer, then its answer: only that is taken, and the first of it", same(out, { value: "mine" }), out);
    check("none of them answered: no message box handled, nothing sent but the one evaluation", same(p.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), p.trace);
  }
  {
    const p = port({ onSend: (f) => later(() => { for (const u of unrelated) f.text(u); }) });
    const out = await browserPeek(p.deps, FB_ORIGIN, "1", 15);
    check("only such frames: no answer, in the time allowed, none of their words", same(out, NO_ANSWER) && same(p.trace, [LIST, DIAL, "send Runtime.evaluate", "close"]), [out, p.trace]);
  }
  {
    // Said before anything was asked: not an answer to it, whatever number it carries.
    const p = port({ dial: async (f, wire) => (f.text(answered(SECRET)), wire), onSend: (f) => later(() => f.text(answered("asked for"))) });
    const out = await browserPeek(p.deps, FB_ORIGIN, "1");
    check("an answer sent before the question: not taken", same(out, { value: "asked for" }), out);
  }
}

/** The globals page() gives the script, for a page that answers the fake Chrome. */
function sandbox(kids: Kid[], url = POST): Record<string, unknown> {
  const root = h("html", {}, h("body", {}, ...kids));
  const u = new URL(url);
  const window: Record<string, unknown> = {};
  window.top = window;
  return {
    window,
    location: Object.freeze({ href: u.href, origin: u.origin, pathname: u.pathname, protocol: u.protocol }),
    document: { readyState: "complete", querySelectorAll: (s: string) => root.querySelectorAll(s) },
    URL,
    getComputedStyle: () => ({ pointerEvents: "auto", display: "block", visibility: "visible", opacity: "1" }),
  };
}

// --- the no-send routing preview: ROUTING_SCRIPT, readRoutingAnswer(), facebookRouting() ---

console.log("\nthe routing preview: the script");
{
  check("neither script has a backslash", !TARGETS_SCRIPT.includes("\\") && !ROUTING_SCRIPT.includes("\\"));
  const bare = ROUTING_SCRIPT.replace(" const found = [];", "").replace(", found.push(id)", "").replace(", ids: found", "");
  check("ROUTING_SCRIPT is TARGETS_SCRIPT plus three insertions, no more", bare === TARGETS_SCRIPT && ROUTING_SCRIPT !== TARGETS_SCRIPT);
  check("TARGETS_SCRIPT gives back no numbers", !TARGETS_SCRIPT.includes("found"));

  const run = (script: string, kids: Kid[]): unknown => new Script(script).runInNewContext(sandbox(kids));
  const replyRow = row("Reply by Badrul", link(`${comment("100001")}&reply_comment_id=100009`), reply());
  const kids = [good("100001"), replyRow, good("100002"), good("100002"), good("100003"), good("100004")];
  const said = run(ROUTING_SCRIPT, kids);
  check("only the structured rows' numbers: not one named by a reply, not one named twice", said === '{"v":1,"ok":true,"candidates":6,"structured":2,"rejected":{"reply-row":1,"duplicate-comment-id":3},"ids":["100003","100004"]}', said);
  check("the same page under TARGETS_SCRIPT: the old answer, no numbers", run(TARGETS_SCRIPT, kids) === '{"v":1,"ok":true,"candidates":6,"structured":2,"rejected":{"reply-row":1,"duplicate-comment-id":3}}');
  check("and readAnswer still refuses the routing answer whole", same(readAnswer(said), { refused: "unreadable" }));
  check("readRoutingAnswer takes it", same(readRoutingAnswer(said), { candidates: 6, structured: 2, unsupported: { "reply-row": 1, "duplicate-comment-id": 3 }, ids: ["100003", "100004"] }), readRoutingAnswer(said));
  check("a refusal from the page reads the same", same(readRoutingAnswer(stop("page-loading")), { refused: "page-loading" }));
}

console.log("\nthe routing preview: what is taken from a page's answer");
{
  const unreadable = { refused: "unreadable" };
  const ok = (o: Record<string, unknown>): string => JSON.stringify({ v: 1, ok: true, candidates: 3, structured: 2, rejected: { nested: 1 }, ids: ["100001", "100002"], ...o });
  check("the honest shape", same(readRoutingAnswer(ok({})), { candidates: 3, structured: 2, unsupported: { nested: 1 }, ids: ["100001", "100002"] }));
  const bad: [string, string][] = [
    ["fewer numbers than structured rows", ok({ ids: ["100001"] })],
    ["more", ok({ ids: ["100001", "100002", "100003"] })],
    ["a leading zero", ok({ ids: ["0100001", "100002"] })],
    ["a number twice", ok({ ids: ["100001", "100001"] })],
    ["a number not as text", ok({ ids: [100001, "100002"] })],
    ["too short", ok({ ids: ["1234", "100002"] })],
    ["words", ok({ ids: ["Aminah Zul", "100002"] })],
    ["ids not a list", ok({ ids: "100001,100002" })],
    ["no ids", JSON.stringify({ v: 1, ok: true, candidates: 3, structured: 2, rejected: { nested: 1 } })],
    ["a key beside them", ok({ note: "x" })],
    ["counts that do not add up", ok({ candidates: 4 })],
    ["ids beside a refusal", JSON.stringify({ v: 1, ok: false, reason: "page-loading", ids: [] })],
    ["too long", ok({}) + " ".repeat(2048 + 200 * 28)],
  ];
  for (const [what, v] of bad) check(`${what}: unreadable`, same(readRoutingAnswer(v), unreadable), readRoutingAnswer(v));
  check("not a string", [undefined, null, 7, {}].every((v) => same(readRoutingAnswer(v), unreadable)));
}

console.log("\nthe routing preview: against the ledger, end to end over a fake Chrome");
{
  const page = [good("100001"), good("100002"), good("100003"), good("100003"), row(AUTHOR, link(comment("100004")))];
  const c = chrome(POST, (expression) => new Script(expression).runInNewContext(sandbox(page)));
  // 100002 is handled; 999999 is in the ledger but not on the page; 0100001 is no ledger spelling and matches nothing.
  const r = await facebookRouting(c.deps, new Set(["100002", "999999", "0100001", "10000"]));
  check("the list once, one connection, one evaluation, hung up", same(c.trace, ONCE), c.trace);
  check("the evaluation is ROUTING_SCRIPT, by value, no gesture", c.sent.length === 1 && c.sent[0]!.params.expression === ROUTING_SCRIPT && c.sent[0]!.params.userGesture === false && c.sent[0]!.params.returnByValue === true);
  check("handled by exact equality: 1 handled, 1 unhandled", r.read === true && r.structured === 2 && r.handled === 1 && r.unhandled === 1 && r.candidates === 5, r);
  check("nothing fit to reply to; nothing known fresh or the owner's", r.eligibleForPosting === 0 && r.timestamps === "unverified" && r.ownPost === "unverified" && r.freshness === "unverified" && r.diagnostic === "facebook-routing-preview", r);
  check("no number from the page or the ledger in the report", !/10000\d|999999|Aminah|Sedap|kedai|comment_id|"ids"/.test(JSON.stringify(r)), r);

  const none = await facebookRouting(chrome(POST, (e) => new Script(e).runInNewContext(sandbox(page))).deps, new Set());
  check("an empty ledger: every structured row unhandled", none.read === true && none.handled === 0 && none.unhandled === 2, none);

  const words = chrome(POST, () => "Aminah Zul: jumpa di 12 Jalan Bukit");
  const w = await facebookRouting(words.deps, new Set(["100002"]));
  check("a page that answers words: unreadable, none passed on", w.read === false && w.side === "page" && w.unsupported === "unreadable" && w.eligibleForPosting === 0 && !/Aminah|100002/.test(JSON.stringify(w)), w);
  const off = chrome("https://m.facebook.com/kedai/posts/77", () => "never");
  const o = await facebookRouting(off.deps, new Set());
  check("off the origin: no connection", o.read === false && o.side === "browser" && o.unsupported === "off-origin" && same(off.trace, ["GET http://127.0.0.1:9222/json/list"]), o);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
