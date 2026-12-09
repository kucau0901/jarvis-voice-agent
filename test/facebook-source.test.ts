// The read-only Facebook source (lib/facebook-source.ts), through the production transport: the real
// browserPeekTab() (lib/browser.ts) over a fake Chrome debugging port, whose one Runtime.evaluate runs the source's
// real in-page script, ROUTING_SCRIPT inside it, in a vm against a small stand-in page. Then the real scheduler
// (lib/facebook-replies.ts) over the real coordinator, with this source as its adapter: with the production
// contracts (none) it refuses, precisely, and nothing is claimed or sent; with test stand-in contracts the whole
// path runs against a fake sender. The contracts here are test stand-ins, not real Facebook markup. Nothing
// reaches Facebook, a real browser, a model or a network.
//
//   node test/facebook-source.test.ts
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { memorySql } from "./sql.ts";
import { importsOf } from "./imports.ts";
import { OWNER } from "../src/worker/lib/context.ts";
import type { BrowserDeps } from "../src/worker/lib/browser.ts";
import { FB_ORIGIN, ROUTING_SCRIPT } from "../src/worker/lib/facebook-targets.ts";
import { NOTICES_MAX } from "../src/worker/lib/facebook-notification-proof.ts";
import { claims, enable, readCandidate, type SendPort } from "../src/worker/lib/facebook-autoreply.ts";
import { EVERY_MS, FacebookReplies } from "../src/worker/lib/facebook-replies.ts";
import { SOURCE_CONTRACTS, SOURCE_REASONS, facebookSource, readSourceAnswer, sourceScript, type SourceContracts } from "../src/worker/lib/facebook-source.ts";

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

// ——— a stand-in for a page: only what the scripts ask of one ———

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
    return this.attrs["data-size"] === "0" ? { width: 0, height: 0 } : { width: 40, height: 16 };
  }
}
const h = (tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): El => new El(tag, attrs, kids);

// Made-up numbers and names only.
const PAGE = "100000000001";
const POST = "200000000001";
const FAN = "300000000001";
const A = "500000000001";
const B = "500000000002";
const OTHER_POST = "200000000009";
const WORDS = "Sedap betul nasi lemak ni";
const T0 = 1_800_000_000_000;
const THREAD = `${FB_ORIGIN}/examplepage/posts/${POST}`;

const commentHref = (id: string, post = POST) => `/examplepage/posts/${post}?comment_id=${id}`;
const row = (id: string, o: Record<string, string> = {}): El =>
  h("div", { role: "article", "aria-label": "Comment by Aminah Zul", "data-test-author": FAN, "data-test-time": String(T0 - 1000), ...o }, h("span", { "data-test-words": "" }, WORDS), h("a", { href: commentHref(id) }, "2m"), h("div", { role: "button" }, "Reply"));
const noticeHref = (id: string, post = POST) => `${FB_ORIGIN}${commentHref(id, post)}&notif_id=1700000000&notif_t=feedback_comment&ref=notif`;
const notice = (href: string, ...extra: Kid[]): El => h("a", { href }, "Aminah Zul commented on your post", ...extra);
const panel = (o: Record<string, string>, ...links: Kid[]): El => h("div", { role: "dialog", "aria-label": "Notifications", "data-test-complete": "yes", "data-test-from": String(T0 - 30 * 3_600_000), ...o }, ...links);
const metas = (): El[] => [h("meta", { name: "test-acting-page", content: PAGE }), h("meta", { name: "test-post-owner", content: PAGE })];

/** Stand-ins for the contracts: they read made-up attributes of the stand-in page, never real Facebook markup. */
const TEST_CONTRACTS: SourceContracts = {
  actingPage: `() => { const m = document.querySelectorAll('meta[name="test-acting-page"]'); return m.length === 1 ? m[0].getAttribute("content") : null; }`,
  postOwner: `() => { const m = document.querySelectorAll('meta[name="test-post-owner"]'); return m.length === 1 ? m[0].getAttribute("content") : null; }`,
  commentAuthor: `(row) => row.getAttribute("data-test-author")`,
  commentTime: `(row) => Number(row.getAttribute("data-test-time"))`,
  commentText: `(row) => { const s = row.querySelectorAll('span[data-test-words]'); return s.length === 1 ? s[0].textContent : null; }`,
  coverage: `(panel) => ({ complete: panel.getAttribute("data-test-complete") === "yes", from: Number(panel.getAttribute("data-test-from")) })`,
};

interface Pg {
  url: string;
  kids: Kid[];
  ready: string;
  /** After this many reads of location.href, it reads `movedTo`. */
  moveAfter?: number;
  movedTo?: string;
  /** What the second tab list says is in front. */
  after?: { id: string; url: string };
  /** Listed with another debugger address. */
  socket?: string;
}

/** `watch`, if given, hands the script its own view of what document queries return (and takes it back for styles). */
interface Watch {
  view: (v: unknown) => unknown;
  unview: (e: El) => El;
}
function sandbox(p: Pg, watch?: Watch) {
  const root = h("html", {}, h("body", {}, ...p.kids));
  const view = watch?.view ?? ((v: unknown) => v);
  const unview = watch?.unview ?? ((e: El) => e);
  let reads = 0;
  const u = new URL(p.url);
  const location = {
    get href() {
      reads++;
      return p.moveAfter !== undefined && reads > p.moveAfter ? p.movedTo! : u.href;
    },
    origin: u.origin,
    pathname: u.pathname,
    protocol: u.protocol,
  };
  const window: Record<string, unknown> = {};
  window.top = window;
  const document = { readyState: p.ready, querySelectorAll: (s: string) => view(root.querySelectorAll(s)) };
  const getComputedStyle = (e: El) => ({ pointerEvents: "auto", display: unview(e).attrs["data-display"] ?? "block", visibility: "visible", opacity: "1" });
  return { window, location, document, URL, getComputedStyle };
}

/** A fake Chrome with one tab on page `p`; each evaluation runs the expression against it as it is then. */
function chrome(p: Pg) {
  const trace: string[] = [];
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let lists = 0;
  const deps: BrowserDeps = {
    base: "http://127.0.0.1:9222",
    fetch: async (url, init) => {
      trace.push(`${init?.method ?? "GET"} ${url}`);
      if (!url.endsWith("/json/list")) return { ok: false, status: 404, text: async () => "" };
      lists++;
      const tab = lists > 1 && p.after ? p.after : { id: "A", url: p.url };
      return { ok: true, status: 200, text: async () => JSON.stringify([{ id: tab.id, type: "page", url: tab.url, webSocketDebuggerUrl: p.socket ?? `ws://127.0.0.1:9222/devtools/page/${tab.id}` }]) };
    },
    dial: async (url, onText) => {
      trace.push(`dial ${url}`);
      return {
        send: (text) => {
          const m = JSON.parse(text) as { id: number; method: string; params: Record<string, unknown> };
          sent.push({ method: m.method, params: m.params });
          trace.push(m.method);
          let value: unknown;
          try {
            value = new Script(String(m.params.expression)).runInNewContext(sandbox(p));
          } catch (e) {
            value = `threw: ${(e as Error).message}`;
          }
          queueMicrotask(() => onText(JSON.stringify({ id: m.id, result: { result: { type: typeof value, value } } })));
        },
        close: () => void trace.push("close"),
      };
    },
    sleep: async () => {},
  };
  return { deps, trace, sent };
}

/** The usual page: the post's thread, comment A structured, the panel open with A's notice. */
function pg(o: Partial<Pg> = {}, kids?: Kid[]): Pg {
  return { url: THREAD, ready: "complete", kids: kids ?? [...metas(), row(A), panel({}, notice(noticeHref(A)))], ...o };
}
const ONCE = ["GET http://127.0.0.1:9222/json/list", "dial ws://127.0.0.1:9222/devtools/page/A", "Runtime.evaluate", "close", "GET http://127.0.0.1:9222/json/list"];
const seenReasons = new Set<string>();
const said = (r: unknown): string | null => {
  const v = r as { ok?: boolean; refused?: string };
  if (v && v.ok === false && typeof v.refused === "string") {
    seenReasons.add(v.refused);
    return v.refused;
  }
  return null;
};
const clock = () => T0;

console.log("the production contracts are none: every method reads, then refuses precisely");
{
  check("SOURCE_CONTRACTS: every one null, and frozen", Object.values(SOURCE_CONTRACTS).every((v) => v === null) && Object.keys(SOURCE_CONTRACTS).length === 6 && Object.isFrozen(SOURCE_CONTRACTS));
  for (const kind of ["probe", "list", "recheck"] as const) {
    const s = sourceScript(kind, SOURCE_CONTRACTS, kind === "recheck" ? A : null);
    check(`the ${kind} script with them: no backslash, no contract code, ROUTING_SCRIPT inside unchanged`, !s.includes("\\") && !s.includes("safe(() => (") && s.includes(ROUTING_SCRIPT), kind);
  }

  const c = chrome(pg());
  const src = facebookSource(c.deps, SOURCE_CONTRACTS, clock);
  const p = await src.probe();
  check("probe: acting-page-unverified, by contract, naming the missing one", said(p) === "acting-page-unverified" && same(p, { ok: false, refused: "acting-page-unverified", side: "contract", unverified: ["actingPage"], evidence: null }), p);
  check("…through the production transport: list, one connection, one evaluation, hung up, listed again", same(c.trace, ONCE), c.trace);
  check("…the evaluation by value, no gesture, silent; no Input, Page or Target method", c.sent.length === 1 && c.sent[0]!.params.returnByValue === true && c.sent[0]!.params.userGesture === false && c.sent[0]!.params.silent === true && c.sent[0]!.method === "Runtime.evaluate");

  const c2 = chrome(pg());
  const l = await facebookSource(c2.deps, SOURCE_CONTRACTS, clock).list();
  check(
    "list on a page where the notice binds to the structured row: ownership-unverified, with the evidence counted",
    said(l) === "ownership-unverified" &&
      same(l, { ok: false, refused: "ownership-unverified", side: "contract", unverified: ["postOwner", "commentAuthor", "commentTime", "commentText", "coverage"], evidence: { notices: 1, bound: 1, offThread: 0, replies: 0, unsafe: 0, structured: 1 } }),
    l,
  );
  check("…no number, name or word of the page in the refusal", !/50000|20000|Aminah|Sedap|examplepage|comment_id/.test(JSON.stringify(l)), l);
  check("…and the same one reading of the front tab", same(c2.trace, ONCE), c2.trace);

  const r = await facebookSource(chrome(pg()).deps, SOURCE_CONTRACTS, clock).recheck(POST, A);
  check("recheck: ownership-unverified, coverage not needed", said(r) === "ownership-unverified" && same((r as { unverified: string[] }).unverified, ["postOwner", "commentAuthor", "commentTime", "commentText"]), r);
}

console.log("\nwith the test stand-in contracts, a page that binds gives items the coordinator reads");
{
  const src = facebookSource(chrome(pg()).deps, TEST_CONTRACTS, clock);
  const p = await src.probe();
  check("probe: the acting page, read at the clock", same(p, { ok: true, pageId: PAGE, observedAt: T0 }), p);
  const l = await src.list();
  const want = { postId: POST, postAuthorId: PAGE, commentId: A, parentId: POST, commentAuthorId: FAN, createdAt: T0 - 1000, observedAt: T0, text: WORDS };
  check("list: one item, bound to the structured row; coverage as the contract says", l.ok === true && same(l.items, [want]) && same(l.coverage, { complete: true, from: T0 - 30 * 3_600_000 }), l);
  check("…which the coordinator reads exactly", l.ok === true && same(readCandidate(l.items[0]), want));
  const r = await src.recheck(POST, A);
  check("recheck: the same item", r.ok === true && same(r.item, want), r);

  const partial = facebookSource(chrome(pg()).deps, { ...TEST_CONTRACTS, commentTime: null }, clock);
  const lp = await partial.list();
  check("with only the comment-time contract missing: comment-time-unverified, and only it named", said(lp) === "comment-time-unverified" && same((lp as { unverified: string[] }).unverified, ["commentTime"]), lp);
  const forged = facebookSource(chrome(pg()).deps, { ...TEST_CONTRACTS, postOwner: 42 as unknown as string, coverage: "   " }, clock);
  check("a contract that is not code, or blank: missing", said(await forged.list()) === "ownership-unverified");
  check("…and null contracts given at run time: the same as none", said(await facebookSource(chrome(pg()).deps, null as unknown as SourceContracts, clock).probe()) === "acting-page-unverified");
}

console.log("\nunread marks, styling and notice words are never read");
{
  const plainPage = pg();
  const marked = pg({}, [...metas(), row(A), panel({}, notice(noticeHref(A), h("span", { "aria-label": "Unread", "data-unread": "true" }, "•")), h("span", {}, "Mark all as read"))]);
  const a = await facebookSource(chrome(plainPage).deps, TEST_CONTRACTS, clock).list();
  const b = await facebookSource(chrome(marked).deps, TEST_CONTRACTS, clock).list();
  check("the same page with an unread mark and more words in the panel: the same answer", same(a, b), [a, b]);

  // An adversarial panel, read by the production list script (the production contracts: none) in the stand-in page,
  // with every touch of the panel and of what is under it recorded. Labels, titles, times, unread marks and words are
  // all there to be taken; hidden links and non-links too. Only each shown link's address may be read or come out.
  const SECRETS = ["LABELSECRET", "TITLESECRET", "TIMESECRET", "WORDSECRET", "UNREADSECRET", "TOOLTIPSECRET", "HIDDENSECRET"];
  const adversarial = panel(
    { title: "TITLESECRET panel" },
    h("span", { "aria-label": "LABELSECRET" }, "WORDSECRET Mark all as read"),
    h(
      "a",
      { href: noticeHref(A), "aria-label": "LABELSECRET Aminah", title: "TITLESECRET", "data-tooltip-content": "TOOLTIPSECRET" },
      "WORDSECRET Aminah Zul commented on your post",
      h("abbr", { "data-utime": "1700000000", title: "TIMESECRET" }, "TIMESECRET 5m"),
      h("span", { "aria-label": "Unread", "data-unread": "UNREADSECRET" }, "•"),
    ),
    h("a", { href: commentHref(B), "aria-label": "LABELSECRET" }, h("time", { datetime: "TIMESECRET" }, "TIMESECRET yesterday")),
    h("a", { href: "https://example.org/elsewhere", title: "TITLESECRET" }, "WORDSECRET"),
    h("a", { href: `${FB_ORIGIN}/HIDDENSECRET/1`, "data-display": "none" }, "WORDSECRET"),
    h("a", { href: `${FB_ORIGIN}/HIDDENSECRET/2`, "data-size": "0" }, "WORDSECRET"),
    h("a", { "aria-label": "LABELSECRET" }, "WORDSECRET no address"),
  );
  const addresses = [noticeHref(A), `${FB_ORIGIN}${commentHref(B)}`, "https://example.org/elsewhere"];

  const touched: string[] = [];
  const raw = new WeakMap<object, El>();
  const where = (e: El): string | null => {
    if (e === adversarial) return "panel";
    for (let u = e.parentElement; u; u = u.parentElement) if (u === adversarial) return e.tag === "a" && e.getAttribute("href") !== null ? "link" : "inner";
    return null;
  };
  const view = (v: unknown): unknown => (v instanceof El ? wrap(v) : Array.isArray(v) && v.length && v.every((x) => x instanceof El) ? v.map(wrap) : v);
  const unview = (e: El): El => raw.get(e) ?? e;
  const wrap = (e: El): El => {
    const p = new Proxy(e, {
      get(t, k) {
        const at = where(t);
        const v: unknown = Reflect.get(t, k, t);
        if (typeof v !== "function") {
          if (at) touched.push(`${at}.${String(k)}`);
          return view(v);
        }
        return (...args: unknown[]) => {
          if (at) touched.push(`${at}.${String(k)}${k === "getAttribute" ? `(${String(args[0])})` : ""}`);
          return view((v as (...a: unknown[]) => unknown).apply(t, args.map((x) => (x instanceof El ? unview(x) : x))));
        };
      },
    });
    raw.set(p, e);
    return p;
  };

  const answer: unknown = new Script(sourceScript("list", SOURCE_CONTRACTS)).runInNewContext(sandbox(pg({}, [row(A), adversarial]), { view, unview }));
  const read = readSourceAnswer(answer, "list");
  const ALLOWED = new Set(["panel.closest", "panel.getBoundingClientRect", "panel.querySelectorAll", "link.closest", "link.getBoundingClientRect", "link.getAttribute(href)"]);
  check(
    "the notices reading takes only each link's address: no unread, time, label or words",
    touched.includes("link.getAttribute(href)") && touched.every((t) => ALLOWED.has(t)),
    [...new Set(touched)],
  );
  check("…what it collects is exactly the shown links' addresses, in order, and nothing for a hidden or address-less one", read.ok && same(read.a.notices, addresses), read.ok ? read.a.notices : read);
  check("…and no label, title, time, unread mark or word of the panel survives anywhere in the page's answer", typeof answer === "string" && !SECRETS.some((x) => answer.includes(x)), answer);
}

console.log("\nevery doubt is a refusal, in its own word");
{
  const T = TEST_CONTRACTS;
  const cases: [string, Pg, string, SourceContracts?][] = [
    ["a tab on another Facebook host", pg({ url: `https://m.facebook.com/examplepage/posts/${POST}` }), "off-origin"],
    ["a tab listed at another machine's debugger", pg({ socket: "ws://10.0.0.9:9222/devtools/page/A" }), "browser-unreachable"],
    ["another tab in front after the reading", pg({ after: { id: "B", url: THREAD } }), "tab-changed"],
    ["the same tab, moved, after the reading", pg({ after: { id: "A", url: `${THREAD}?x=1` } }), "tab-changed"],
    ["a page still loading", pg({ ready: "loading" }), "page-loading"],
    ["a sign-in page", pg({ url: `${FB_ORIGIN}/login/` }), "auth-or-checkpoint"],
    ["a checkpoint", pg({ url: `${FB_ORIGIN}/checkpoint/1501092823525282` }), "auth-or-checkpoint"],
    ["no notifications panel open", pg({}, [...metas(), row(A)]), "no-notifications-surface"],
    ["the panel hidden", pg({}, [...metas(), row(A), panel({ "aria-hidden": "true" }, notice(noticeHref(A)))]), "no-notifications-surface"],
    ["the panel not drawn", pg({}, [...metas(), row(A), panel({ "data-display": "none" }, notice(noticeHref(A)))]), "no-notifications-surface"],
    ["two panels", pg({}, [...metas(), row(A), panel({}, notice(noticeHref(A))), panel({})]), "many-notifications-surfaces"],
    ["more links in the panel than are read", pg({}, [...metas(), row(A), panel({}, ...Array.from({ length: NOTICES_MAX + 1 }, (_, i) => notice(`${FB_ORIGIN}/events/${i + 1}`)))]), "too-many-notices"],
    ["the page moving during the reading", pg({ moveAfter: 4, movedTo: `${THREAD}?comment_id=${B}` }), "navigated"],
    ["the front tab not on a thread", pg({ url: `${FB_ORIGIN}/` }), "landing-unsupported-thread"],
    ["the front tab on a thread named twice", pg({ url: `${FB_ORIGIN}/permalink.php?story_fbid=${POST}&id=${PAGE}&id=${PAGE}` }), "landing-unsupported-thread"],
    ["a notice for a comment not structured here", pg({}, [...metas(), row(A), panel({}, notice(noticeHref(A)), notice(noticeHref(B)))]), "not-structured"],
    ["a comment whose row has two Reply controls", pg({}, [...metas(), h("div", { role: "article", "aria-label": "Comment by X" }, h("a", { href: commentHref(A) }, "2m"), h("div", { role: "button" }, "Reply"), h("div", { role: "button" }, "Reply")), panel({}, notice(noticeHref(A)))]), "not-structured"],
    ["two notices naming one comment", pg({}, [...metas(), row(A), panel({}, notice(noticeHref(A)), notice(`${noticeHref(A)}&x=2`))]), "ambiguous-comment"],
    ["a reply notice naming it as parent", pg({}, [...metas(), row(A), panel({}, notice(noticeHref(A)), notice(`${noticeHref(A)}&reply_comment_id=600000000001`))]), "ambiguous-comment"],
    ["a notice to a checkpoint", pg({}, [...metas(), row(A), panel({}, notice(noticeHref(A)), notice(`${FB_ORIGIN}/checkpoint/1`))]), "challenge-notice"],
    ["a pfbid post under a first segment that is not an owner's (groups)", pg({ url: `${FB_ORIGIN}/groups/posts/pfbid0${"a".repeat(30)}` }, [...metas(), panel({})]), "post-id-not-numeric"],
    ["a pfbid post in a permalink.php query", pg({ url: `${FB_ORIGIN}/permalink.php?story_fbid=pfbid0${"a".repeat(30)}&id=${PAGE}` }, [...metas(), panel({})]), "post-id-not-numeric"],
    ["an owner that is not a number", pg({}, [h("meta", { name: "test-post-owner", content: "Example Page" }), row(A), panel({}, notice(noticeHref(A)))]), "ownership-unreadable", T],
    ["an author that is not a number", pg({}, [...metas(), row(A, { "data-test-author": "Aminah" }), panel({}, notice(noticeHref(A)))]), "comment-author-unreadable", T],
    ["a time that is not one", pg({}, [...metas(), row(A, { "data-test-time": "2 minutes ago" }), panel({}, notice(noticeHref(A)))]), "comment-time-unreadable", T],
    ["no words found", pg({}, [...metas(), h("div", { role: "article", "aria-label": "Comment by X", "data-test-author": FAN, "data-test-time": "1" }, h("a", { href: commentHref(A) }, "2m"), h("div", { role: "button" }, "Reply")), panel({}, notice(noticeHref(A)))]), "comment-text-unreadable", T],
    ["coverage not said", pg({}, [...metas(), row(A), panel({ "data-test-from": "yesterday" }, notice(noticeHref(A)))]), "coverage-unreadable", T],
  ];
  for (const [what, page, reason, contracts] of cases) {
    const c = chrome(page);
    const l = await facebookSource(c.deps, contracts ?? T, clock).list();
    const sent = c.sent.map((s) => s.method);
    check(`${what}: ${reason}, nothing but one evaluation sent`, said(l) === reason && sent.every((m) => m === "Runtime.evaluate") && sent.length <= 1, { l, sent });
  }

  const off = chrome(pg({ url: `https://m.facebook.com/x/posts/${POST}` }));
  await facebookSource(off.deps, TEST_CONTRACTS, clock).list();
  check("off the origin: never connected", off.trace.length === 1 && off.trace[0]!.endsWith("/json/list"), off.trace);

  const other = pg({}, [...metas(), row(A), panel({}, notice(noticeHref(A)), notice(noticeHref(B, OTHER_POST)))]);
  const lo = await facebookSource(chrome(other).deps, TEST_CONTRACTS, clock).list();
  check("a comment notice on another post: A still listed, but coverage never complete", lo.ok === true && lo.items.length === 1 && lo.coverage.complete === false && lo.evidence.offThread === 1, lo);

  const words = chrome(pg());
  words.deps.dial = async (_u, onText) => ({ send: (t) => queueMicrotask(() => onText(JSON.stringify({ id: JSON.parse(t).id, result: { result: { type: "string", value: "Aminah Zul: jumpa di 12 Jalan Bukit" } } }))), close: () => {} });
  const w = await facebookSource(words.deps, TEST_CONTRACTS, clock).list();
  check("a page that answers words: unreadable, none passed on", said(w) === "unreadable" && !/Aminah|Jalan/.test(JSON.stringify(w)), w);
  check("an answer with a key beside the shape: unreadable", same(readSourceAnswer(JSON.stringify({ v: 1, ok: false, reason: "page-loading", note: "x" }), "list"), { ok: false, reason: "unreadable" }));
  check("a browser reason said by the page: unreadable", same(readSourceAnswer(JSON.stringify({ v: 1, ok: false, reason: "tab-changed" }), "list"), { ok: false, reason: "unreadable" }));

  const src = facebookSource(chrome(pg()).deps, TEST_CONTRACTS, clock);
  const bad = chrome(pg());
  const r0 = await facebookSource(bad.deps, TEST_CONTRACTS, clock).recheck("abc", A);
  check("recheck of a post that is not a number: bad-request, the browser never asked", said(r0) === "bad-request" && bad.trace.length === 0, bad.trace);
  check("recheck on another post's thread: wrong-thread", said(await src.recheck(OTHER_POST, A)) === "wrong-thread");
  check("recheck of a comment not structured here: not-structured", said(await src.recheck(POST, B)) === "not-structured");
  const landedOther = facebookSource(chrome(pg({ url: `${THREAD}?comment_id=${B}` })).deps, TEST_CONTRACTS, clock);
  check("recheck on an address naming another comment: wrong-comment", said(await landedOther.recheck(POST, A)) === "wrong-comment");
  check("recheck needs no notifications panel", (await facebookSource(chrome(pg({}, [...metas(), row(A)])).deps, TEST_CONTRACTS, clock).recheck(POST, A)).ok === true);
}

console.log("\nthe comment row as seen live: two opaque profile links beside the numeric timestamp link");
{
  // Made-up tokens, never decoded: the author's avatar and name link to the profile with a comment_id that is not a number.
  const OPAQUE = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789aBcDeFgHiJkLmNoPqRsT";
  const OPAQUE2 = [...OPAQUE].reverse().join("");
  const profile = (t: string, extra = ""): string => `/aminah.zul?comment_id=${t}&__tn__=R]-R${extra}`;
  const liveRow = (id: string, a = profile(OPAQUE), b = profile(OPAQUE2)): El =>
    h(
      "div",
      { role: "article", "aria-label": "Comment by Aminah Zul", "data-test-author": FAN, "data-test-time": String(T0 - 1000) },
      h("a", { href: a }, "Aminah Zul"),
      h("a", { href: b }, "Aminah Zul"),
      h("span", { "data-test-words": "" }, WORDS),
      h("a", { href: commentHref(id) }, "2m"),
      h("div", { role: "button" }, "Reply"),
    );
  const livePage = (o: Partial<Pg> = {}, r = liveRow(A)) => pg(o, [...metas(), r, panel({}, notice(noticeHref(A)))]);

  const prod = await facebookSource(chrome(livePage()).deps, SOURCE_CONTRACTS, clock).list();
  check(
    "production contracts: the row is structured and binds, then ownership-unverified as ever",
    said(prod) === "ownership-unverified" && same((prod as { evidence: unknown }).evidence, { notices: 1, bound: 1, offThread: 0, replies: 0, unsafe: 0, structured: 1 }),
    prod,
  );
  check("…no token, name or number in the refusal", !/AbCd|aminah|50000|20000|comment_id/.test(JSON.stringify(prod)), prod);
  check("production recheck: ownership-unverified", said(await facebookSource(chrome(livePage()).deps, SOURCE_CONTRACTS, clock).recheck(POST, A)) === "ownership-unverified");

  const src = facebookSource(chrome(livePage()).deps, TEST_CONTRACTS, clock);
  const want = { postId: POST, postAuthorId: PAGE, commentId: A, parentId: POST, commentAuthorId: FAN, createdAt: T0 - 1000, observedAt: T0, text: WORDS };
  const l = await src.list();
  check("stand-in contracts: the one item, by the timestamp link's number", l.ok === true && same(l.items, [want]), l);
  const r = await src.recheck(POST, A);
  check("…and recheck finds the same row", r.ok === true && same(r.item, want), r);

  // Every refusal around it is as it was.
  check("recheck on another post's thread: wrong-thread", said(await src.recheck(OTHER_POST, A)) === "wrong-thread");
  check("recheck of another comment: not-structured", said(await src.recheck(POST, B)) === "not-structured");
  check("on an address naming another comment: wrong-comment", said(await facebookSource(chrome(livePage({ url: `${THREAD}?comment_id=${B}` })).deps, TEST_CONTRACTS, clock).recheck(POST, A)) === "wrong-comment");
  check("the front tab not on a thread: landing-unsupported-thread", said(await facebookSource(chrome(livePage({ url: `${FB_ORIGIN}/examplepage` })).deps, TEST_CONTRACTS, clock).list()) === "landing-unsupported-thread");
  const refusedAs = async (what: string, rowEl: El): Promise<void> => {
    const got = await facebookSource(chrome(livePage({}, rowEl)).deps, TEST_CONTRACTS, clock).list();
    check(`${what}: not-structured`, said(got) === "not-structured", got);
  };
  await refusedAs("a profile link with a competing number", liveRow(A, `/aminah.zul?comment_id=${B}`));
  await refusedAs("a profile link with a reply_comment_id", liveRow(A, profile(OPAQUE, `&reply_comment_id=${B}`)));
  await refusedAs("a profile link with a thread selector", liveRow(A, profile(OPAQUE, `&story_fbid=${POST}`)));
  await refusedAs("a malformed post link with an opaque comment_id", liveRow(A, `/examplepage/posts/${POST}?comment_id=${OPAQUE}`));
  await refusedAs("a profile link on another host", liveRow(A, `https://m.facebook.com${profile(OPAQUE)}`));
  await refusedAs("a profile link with a fragment", liveRow(A, `${profile(OPAQUE)}#x`));
  const nested = h("div", { role: "article", "aria-label": "Comment by X" }, liveRow(A));
  await refusedAs("the row nested in another", nested);
}

console.log("\na post known only by a pfbid, in the one shape seen: keyed exactly, ownership and time still from their contracts");
{
  // Synthetic tokens and owner segments only.
  const TOKEN = `pfbid0${"Ab1".repeat(10)}`;
  const KEY = `pfbid:examplepage:${TOKEN}`;
  const AT = `${FB_ORIGIN}/examplepage/posts/${TOKEN}`;
  const rowOn = (id: string, o: Record<string, string> = {}): El =>
    h("div", { role: "article", "aria-label": "Comment by Aminah Zul", "data-test-author": FAN, "data-test-time": String(T0 - 1000), ...o }, h("span", { "data-test-words": "" }, WORDS), h("a", { href: commentHref(id, TOKEN) }, "2m"), h("div", { role: "button" }, "Reply"));
  const kids = () => [...metas(), rowOn(A), panel({}, notice(`${FB_ORIGIN}${commentHref(A, TOKEN)}&notif_id=1`))];
  const page = (url = AT) => pg({ url }, kids());

  const prod = await facebookSource(chrome(page()).deps, SOURCE_CONTRACTS, clock).list();
  check("production contracts: the pfbid thread now binds, then refuses ownership-unverified (not post-id-not-numeric)", said(prod) === "ownership-unverified" && (prod as { evidence: { bound: number } }).evidence.bound === 1, prod);
  check("…and no token, owner segment or key in the refusal", !/pfbid|examplepage/.test(JSON.stringify(prod)), prod);
  check("production recheck with the key: ownership-unverified", said(await facebookSource(chrome(page()).deps, SOURCE_CONTRACTS, clock).recheck(KEY, A)) === "ownership-unverified");

  const src = facebookSource(chrome(page()).deps, TEST_CONTRACTS, clock);
  const l = await src.list();
  const want = { postId: KEY, postAuthorId: PAGE, commentId: A, parentId: KEY, commentAuthorId: FAN, createdAt: T0 - 1000, observedAt: T0, text: WORDS };
  check("with the stand-ins: the item's post and parent are the opaque key; owner, author and comment numeric", l.ok === true && same(l.items, [want]), l);
  check("…which the coordinator reads exactly", l.ok === true && same(readCandidate(l.items[0]), want));
  const r = await src.recheck(KEY, A);
  check("recheck with the exact key: the same item", r.ok === true && same(r.item, want), r);

  const noOwner = await facebookSource(chrome(pg({ url: AT }, [h("meta", { name: "test-post-owner", content: "examplepage" }), rowOn(A), panel({}, notice(`${FB_ORIGIN}${commentHref(A, TOKEN)}`))])).deps, TEST_CONTRACTS, clock).list();
  check("the owner contract answering the path's segment, not a number: ownership-unreadable", said(noOwner) === "ownership-unreadable", noOwner);
  const noTime = await facebookSource(chrome(pg({ url: AT }, [...metas(), rowOn(A, { "data-test-time": "just now" }), panel({}, notice(`${FB_ORIGIN}${commentHref(A, TOKEN)}`))])).deps, TEST_CONTRACTS, clock).list();
  check("a comment time that is not one: comment-time-unreadable", said(noTime) === "comment-time-unreadable", noTime);
  const noTimeContract = await facebookSource(chrome(page()).deps, { ...TEST_CONTRACTS, commentTime: null }, clock).list();
  check("no comment-time contract: comment-time-unverified", said(noTimeContract) === "comment-time-unverified", noTimeContract);

  const other = `pfbid0${"Ab2".repeat(10)}`;
  const wrong: [string, string, string][] = [
    ["another pfbid on the same owner", `pfbid:examplepage:${other}`, "wrong-thread"],
    ["the same pfbid on another owner", `pfbid:otherpage:${TOKEN}`, "wrong-thread"],
    ["the same pfbid on the owner re-cased", `pfbid:ExamplePage:${TOKEN}`, "wrong-thread"],
    ["a numeric post", POST, "wrong-thread"],
    ["the bare pfbid", TOKEN, "bad-request"],
    ["the thread key", `posts:examplepage:${TOKEN}`, "bad-request"],
    ["an unrelated first segment", `pfbid:groups:${TOKEN}`, "bad-request"],
  ];
  for (const [what, key, reason] of wrong) check(`recheck with ${what}: ${reason}`, said(await src.recheck(key, A)) === reason);
  check("recheck with the key as the comment too: bad-request", said(await src.recheck(KEY, KEY)) === "bad-request");

  const onOther = await facebookSource(chrome(page(`${FB_ORIGIN}/otherpage/posts/${TOKEN}`)).deps, TEST_CONTRACTS, clock).list();
  check("the same pfbid under another owner segment: its notice is off-thread, nothing bound", onOther.ok === true && onOther.items.length === 0 && onOther.evidence.offThread === 1 && onOther.coverage.complete === false, onOther);
}

console.log("\nthe real scheduler with this source: production contracts refuse, nothing is claimed or sent");
{
  const sql = memorySql();
  let t = T0;
  const page = pg();
  const c = chrome(page);
  let armed = 0;
  let asked = 0;
  const sender: SendPort = {
    send: async (_target, _text, ready) => {
      armed++;
      if (!(await ready([]))) return { outcome: "abandoned", reason: "held-back", replyId: null };
      return { outcome: "verified", reason: "verified", replyId: "600000000077" };
    },
  };
  const make = (contracts: SourceContracts) =>
    new FacebookReplies({ sql, person: OWNER, clock: () => t, handled: async () => new Set(), adapter: facebookSource(c.deps, contracts, () => t), sender, ask: async () => (asked++, "Terima kasih!") });
  enable(sql, OWNER, { pageId: PAGE, postIds: [POST] }, t);
  const since = t;
  t += 60_000;
  const prod = make(SOURCE_CONTRACTS);
  const r = await prod.tick();
  check("a tick: not-ready, with the source's own word", r.outcome === "not-ready" && (r as { reason: string }).reason === "acting-page-unverified", r);
  check("…nothing claimed, nothing drafted, the sender never called", claims(sql, OWNER).length === 0 && asked === 0 && armed === 0);
  check("…only reading went to the browser", c.sent.every((s) => s.method === "Runtime.evaluate"), c.sent.map((s) => s.method));
  check("…and the status shows it", prod.status()?.runs[0]?.reason === "acting-page-unverified");

  // The same path with the test stand-ins: a baseline, then one new comment, sent through the fake sender.
  page.kids = [...metas(), row(A, { "data-test-time": String(since - 3_600_000) }), panel({ "data-test-from": String(since - 25 * 3_600_000) }, notice(noticeHref(A)))];
  t += EVERY_MS;
  const full = make(TEST_CONTRACTS);
  const b = await full.tick();
  check("with the stand-ins: the first ready run is the baseline, of the one comment, nothing sent", b.outcome === "baseline" && (b as { count: number }).count === 1 && armed === 0 && asked === 0, b);
  page.kids = [
    ...metas(),
    row(A, { "data-test-time": String(since - 3_600_000) }),
    row(B, { "data-test-time": String(since + 1000) }),
    panel({ "data-test-from": String(since - 25 * 3_600_000) }, notice(noticeHref(B)), notice(noticeHref(A))),
  ];
  t += EVERY_MS;
  const v = await full.tick();
  check("…then the new comment, past the baseline: drafted once, through the gate, verified", v.outcome === "verified" && (v as { commentId: string }).commentId === B && armed === 1 && asked === 1, v);
  check("…one claim, for it alone", same(claims(sql, OWNER).map((x) => [x.commentId, x.state]), [[B, "verified"]]), claims(sql, OWNER));
  check("…and still nothing but readings sent to the browser by the source", c.sent.every((s) => s.method === "Runtime.evaluate"));
}

console.log("\nwhat the module is: reading only");
{
  const self = readFileSync(new URL("../src/worker/lib/facebook-source.ts", import.meta.url), "utf8");
  const code = self.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  check("no input, navigation, reload, tab opening, fetch, storage or console", !/Input\.|dispatch|insertText|press\(|reload|Page\.|Target\.|json\/new|fetch\(|localStorage|sessionStorage|console\.|\.click\(|\.focus\(|scroll/.test(code));
  const imp = importsOf(self);
  check("it imports the browser's read-only peek and its type, the targets reading, the link reader and the ID check", same(imp.map((m) => [m.spec, m.names]), [
    ["./browser.ts", ["browserPeekTab", "BrowserDeps"]],
    ["./facebook-targets.ts", ["FB_ORIGIN", "IN_PAGE_REASONS", "MAX_ROWS", "ROUTING_SCRIPT", "readRoutingAnswer"]],
    ["./facebook-notification-proof.ts", ["NOTICES_MAX", "linkOf", "postKeyOfThread", "Link"]],
    ["./handled.ts", ["isCommentId", "isPostKey"]],
  ]), imp);
  const unknown = [...seenReasons].filter((r) => !SOURCE_REASONS.includes(r));
  check("every refusal seen is one of SOURCE_REASONS", unknown.length === 0 && seenReasons.size > 15, { unknown, seen: [...seenReasons] });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
