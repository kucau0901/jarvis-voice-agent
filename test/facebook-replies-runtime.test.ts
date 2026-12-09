// The production wiring of Facebook replies (lib/facebook-replies-runtime.ts): the real scheduler, coordinator, source
// and exact sender, with a real SQLite in memory and a hand-moved clock, over a synthetic Chrome debugging port that
// answers at the protocol level for one made-up post. With the production contracts (none) every path fails closed:
// no wake, no tick, enable refused and nothing written, and the no-send preflight only reads. With test stand-in
// contracts (non-empty words; the synthetic page answers for them) the whole path runs: enable proves itself, the
// first wake is a baseline, then one verified send, a restart that never sends again, and disable. Nothing reaches
// Facebook, a real browser, a model or a network.
//
//   node test/facebook-replies-runtime.test.ts
import { memorySql } from "./sql.ts";
import { OWNER } from "../src/worker/lib/context.ts";
import type { BrowserDeps } from "../src/worker/lib/browser.ts";
import { FB_ORIGIN, ROUTING_SCRIPT } from "../src/worker/lib/facebook-targets.ts";
import { claims, enable, readConfig } from "../src/worker/lib/facebook-autoreply.ts";
import { EVERY_MS, LEASE_MS, REPLY_INSTRUCTIONS, type RunRecord } from "../src/worker/lib/facebook-replies.ts";
import { SOURCE_CONTRACTS, type SourceContracts } from "../src/worker/lib/facebook-source.ts";
import { EXACT_CONTRACTS, type ExactContracts } from "../src/worker/lib/facebook-exact-sender.ts";
import { STOP, productionReplies, repliesRuntime, repliesSaid, type RepliesRuntimeDeps } from "../src/worker/lib/facebook-replies-runtime.ts";
import type { Sql } from "../src/worker/lib/transcript.ts";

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
const POST = "200000000001";
const FAN = "300000000001";
const A = "500000000001";
const B = "500000000002";
const C = "500000000003";
const T0 = 1_800_000_000_000;
const THREAD = `${FB_ORIGIN}/examplepage/posts/${POST}`;
const DRAFT = "Terima kasih, kami buka jam sembilan.";

/** Stand-ins: non-empty words, so the runtime builds the parts. The synthetic page below answers for them. */
const TEST_SOURCE: SourceContracts = { actingPage: "() => 0", postOwner: "() => 0", commentAuthor: "() => 0", commentTime: "() => 0", commentText: "() => 0", coverage: "() => 0" };
const TEST_EXACT: ExactContracts = { author: "() => 0", replies: "() => 0", submit: "control" };
const TEST = { source: TEST_SOURCE, exact: TEST_EXACT };

// ——— a synthetic Chrome debugging port, answering at the protocol level ———

interface Comment {
  id: string;
  author: string;
  time: number;
  text: string;
}
interface Reply {
  id: string;
  parent: string;
  author: string;
  text: string;
  own: boolean;
}
function fakePage() {
  const f = {
    url: THREAD,
    acting: PAGE,
    comments: [] as Comment[],
    replies: new Map<string, Reply[]>(),
    composer: null as null | { text: string },
    target: "",
    seq: 600000000001,
    sent: [] as { method: string; params: Record<string, unknown> }[],
    fetched: [] as string[],
    /** Fresh deps made, by what for. */
    made: { read: 0, send: 0 },
  };
  const routing = () => JSON.stringify({ v: 1, ok: true, candidates: f.comments.length, structured: f.comments.length, rejected: {}, ids: f.comments.map((c) => c.id) });
  const facts = (c: Comment) => ({ id: c.id, row: true, author: c.author, time: c.time, text: c.text });
  const noticeHref = (id: string) => `${FB_ORIGIN}/examplepage/posts/${POST}?comment_id=${id}&notif_id=1700000000&notif_t=feedback_comment&ref=notif`;
  const answer = (x: string): string => {
    if (x === ROUTING_SCRIPT) return routing();
    const kind = /\/\*fb-source:(\w+)\*\//.exec(x)?.[1];
    if (kind) {
      const only = /const comments = \["(\d+)"\]\.map/.exec(x)?.[1] ?? null;
      const comments = kind === "probe" ? [] : kind === "list" ? f.comments : f.comments.filter((c) => c.id === only);
      return JSON.stringify({
        v: 1,
        ok: true,
        href: f.url,
        routing: routing(),
        notices: kind === "list" ? f.comments.map((c) => noticeHref(c.id)) : null,
        facts: { page: kind === "probe" ? f.acting : null, owner: kind === "probe" ? null : PAGE, comments: comments.map(facts), coverage: kind === "list" ? { complete: true, from: 1 } : null },
      });
    }
    const mark = /\/\*exact:(\w+)\*\//.exec(x)?.[1];
    const id = /const ID = "(\d+)";/.exec(x)?.[1] ?? "";
    f.target = id;
    let got: unknown;
    if (mark === "locate") got = { x: 10, y: 10 };
    else if (mark === "composer")
      got = f.composer
        ? { tied: 1, focused: true, stray: false, foreign: false, text: f.composer.text, author: "Aminah Zul", submit: { x: 20, y: 20 } }
        : { tied: 0, focused: false, stray: false, foreign: false, text: "", author: "Aminah Zul", submit: "submit-unclear" };
    else if (mark === "replies") got = { complete: true, items: f.replies.get(id) ?? [] };
    else return JSON.stringify({ v: 1, ok: false, reason: "page-error" });
    return JSON.stringify({ v: 1, ok: true, href: f.url, got });
  };
  const deps = (what: "read" | "send"): BrowserDeps => {
    f.made[what]++;
    return {
      base: "http://127.0.0.1:9222",
      fetch: async (url, init) => {
        f.fetched.push(`${init?.method ?? "GET"} ${url}`);
        if (url.endsWith("/json/list")) return { ok: true, status: 200, text: async () => JSON.stringify([{ id: "A", type: "page", url: f.url, webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/A" }]) };
        return { ok: false, status: 404, text: async () => "" };
      },
      dial: async (_url, onText) => ({
        send: (text) => {
          const m = JSON.parse(text) as { id: number; method: string; params?: Record<string, unknown> };
          const params = m.params ?? {};
          f.sent.push({ method: m.method, params });
          const say = (o: unknown) => queueMicrotask(() => onText(JSON.stringify(o)));
          if (m.method === "Runtime.evaluate") return say({ id: m.id, result: { result: { type: "string", value: answer(String(params.expression)) } } });
          if (m.method === "Input.dispatchMouseEvent" && params.type === "mousePressed") {
            if (params.x === 10) f.composer = { text: "" };
            else if (params.x === 20 && f.composer) {
              const list = f.replies.get(f.target) ?? [];
              list.push({ id: String(f.seq++), parent: f.target, author: "Example Page", text: f.composer.text, own: true });
              f.replies.set(f.target, list);
              f.composer = null;
            }
          }
          if (m.method === "Input.insertText" && f.composer) f.composer.text += String(params.text);
          if (m.method === "Page.reload") f.composer = null;
          say({ id: m.id, result: {} });
        },
        close: () => {},
      }),
      sleep: async () => {},
    };
  };
  const inputs = () => f.sent.filter((s) => s.method.startsWith("Input.") || s.method === "Page.reload");
  const sends = () => f.sent.filter((s) => s.method === "Input.dispatchMouseEvent" && s.params.type === "mousePressed" && s.params.x === 20).length;
  const touched = () => f.fetched.length + f.sent.length + f.made.read + f.made.send;
  return { f, deps, inputs, sends, touched };
}

function world() {
  const sql = memorySql();
  const page = fakePage();
  const w = {
    sql,
    page,
    t: T0,
    asks: [] as unknown[][],
    askable: 0,
    canAsk: true,
    reports: [] as RunRecord[],
    handled: new Set<string>(),
  };
  return w;
}
type World = ReturnType<typeof world>;

function deps(w: World, over: Partial<RepliesRuntimeDeps> = {}): RepliesRuntimeDeps {
  return {
    sql: w.sql,
    clock: () => w.t,
    handled: async () => w.handled,
    readBrowser: () => w.page.deps("read"),
    sendBrowser: () => w.page.deps("send"),
    ask: async (...args: unknown[]) => (w.asks.push(args), DRAFT),
    askable: async () => (w.askable++, w.canAsk),
    report: async (r) => void w.reports.push(r),
    ...over,
  };
}
const tables = (sql: Sql) => sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'fb_%' ORDER BY name").toArray().map((r) => String(r.name));
const schedRows = (sql: Sql) => (tables(sql).includes("fb_replies_sched") ? sql.exec("SELECT next_at, lease_until FROM fb_replies_sched").toArray() : []);
const comment = (w: World, id: string, at = w.t - 1000) => w.page.f.comments.push({ id, author: FAN, time: at, text: `Pukul berapa buka? PRIVATE-${id}` });

console.log("production contracts: none, and so nothing runs");
{
  check("(SOURCE_CONTRACTS all null, EXACT_CONTRACTS null)", Object.values(SOURCE_CONTRACTS).every((v) => v === null) && EXACT_CONTRACTS === null);
  const w = world();
  const r = productionReplies(deps(w));
  check("never configured: no wake", r.wake() === null);
  check("…a tick is nothing: no browser, no model, no table created", (await r.tick()) === null && w.page.touched() === 0 && w.asks.length === 0 && tables(w.sql).length === 0, tables(w.sql));
  const missing = r.missing();
  check("missing: every source contract and the exact sender's, in order", same(missing, ["source.actingPage", "source.postOwner", "source.commentAuthor", "source.commentTime", "source.commentText", "source.coverage", "exact.contracts"]), missing);

  const s = r.status();
  check("status: not ready, the same gaps, not active, no sender, no wake, and how to stop it", s.ready === false && same(s.missing, missing) && s.active === false && (s.parts as { sender: boolean }).sender === false && (s.schedule as { nextWake: unknown }).nextWake === null && same(s.stop, STOP), s);
  check("…and status asked nothing of the browser or a model", w.page.touched() === 0 && w.asks.length === 0);

  const e = await r.enable({ pageId: PAGE, postIds: [POST] });
  check("enable: 409, the gaps named, nothing written", !e.ok && e.status === 409 && same(e.missing, missing) && (!tables(w.sql).includes("fb_autoreply_config") || readConfig(w.sql, OWNER) === null), e);
  check("…the browser never asked, the model never asked whether it can answer", w.page.touched() === 0 && w.askable === 0);

  const bad = await r.enable({ pageId: "Example Page", postIds: [POST] });
  check("enable with a page that is not a number: 400 before anything", !bad.ok && bad.status === 400 && w.page.touched() === 0, bad);
  const bad2 = await r.enable({ pageId: PAGE, postIds: [POST, POST] });
  check("enable with a post twice: 400 before anything", !bad2.ok && bad2.status === 400 && w.page.touched() === 0, bad2);

  const p = await r.preflight();
  const probe = p.probe as Record<string, unknown>;
  const list = p.list as Record<string, unknown>;
  check("preflight: no-send, read, the probe refused for the acting page's contract", p.noSend === true && p.read === true && probe.ok === false && probe.refused === "acting-page-unverified" && probe.side === "contract", p);
  check("…the listing refused for ownership, naming the contracts it lacks", list.ok === false && list.refused === "ownership-unverified" && same(list.unverified, ["postOwner", "commentAuthor", "commentTime", "commentText", "coverage"]), list);
  check("…only readings went to the browser: no input, no reload", w.page.f.sent.length > 0 && w.page.f.sent.every((x) => x.method === "Runtime.evaluate") && w.page.inputs().length === 0, w.page.f.sent.map((x) => x.method));
  check("…no draft, no claim, no schedule, no lease, no scheduler table", w.asks.length === 0 && !tables(w.sql).some((n) => n.startsWith("fb_replies")) && (!tables(w.sql).includes("fb_autoreply") || claims(w.sql, OWNER).length === 0), tables(w.sql));
  check("…and the sender was never even built for it", w.page.f.made.send === 0);
}
{
  // An enabled config already in storage (written straight to it, as no route can now): still nothing runs.
  const w = world();
  enable(w.sql, OWNER, { pageId: PAGE, postIds: [POST] }, w.t);
  w.t += 60_000;
  comment(w, A);
  const r = productionReplies(deps(w));
  check("enabled in storage, production contracts: no wake (the missing readiness wins)", r.wake() === null);
  check("…a tick is nothing: no browser, no model, no claim", (await r.tick()) === null && w.page.touched() === 0 && w.asks.length === 0 && claims(w.sql, OWNER).length === 0);
  const s = r.status();
  check("…status says on, not ready, no wake", s.active === true && s.ready === false && (s.schedule as { nextWake: unknown }).nextWake === null, s);
  check("disable: always allowed, off", same(r.disable(), { ok: true, active: false }) && readConfig(w.sql, OWNER)?.enabled === false);
}
{
  const w = world();
  const none = repliesRuntime(deps(w, { readBrowser: null, sendBrowser: null }), TEST);
  check("every contract there, but no browser: missing the browser, no wake", same(none.missing(), ["browser"]) && none.wake() === null);
  const p = await none.preflight();
  check("…preflight reads nothing: read false", p.read === false && p.probe === null && w.page.touched() === 0, p);
  const e = await none.enable({ pageId: PAGE, postIds: [POST] });
  check("…enable 409", !e.ok && e.status === 409 && same(e.missing, ["browser"]), e);
  const nd = repliesRuntime(deps(w, { ask: null }), TEST);
  check("no drafter: missing the drafter", same(nd.missing(), ["drafter"]));
  const blank = repliesRuntime(deps(w), { source: { ...TEST_SOURCE, coverage: "  " }, exact: { ...TEST_EXACT, submit: "enter" as never } });
  check("a blank contract, a sender submitting any other way: both missing", same(blank.missing(), ["source.coverage", "exact.contracts"]), blank.missing());
}

console.log("\nenable proves every real part in the same request, or writes nothing");
{
  const w = world();
  const r = repliesRuntime(deps(w), TEST);
  check("every part there: ready, nothing missing", same(r.missing(), []) && r.status().ready === true);
  w.canAsk = false;
  const noModel = await r.enable({ pageId: PAGE, postIds: [POST] });
  check("no model can answer now: 409, browser not asked, nothing written", !noModel.ok && noModel.status === 409 && same(noModel.missing, ["model"]) && w.page.touched() === 0 && readConfig(w.sql, OWNER) === null, noModel);
  w.canAsk = true;
  w.page.f.acting = "100000000002";
  const other = await r.enable({ pageId: PAGE, postIds: [POST] });
  check("the browser acting as another page: 409, nothing written", !other.ok && other.status === 409 && readConfig(w.sql, OWNER) === null, other);
  w.page.f.acting = PAGE;
  w.page.f.url = "https://www.facebook.com/login/";
  const off = await r.enable({ pageId: PAGE, postIds: [POST] });
  check("the tab at a sign-in page: 409, nothing written", !off.ok && off.status === 409 && readConfig(w.sql, OWNER) === null, off);
  w.page.f.url = THREAD;
  check("none of that sent any input", w.page.inputs().length === 0 && w.asks.length === 0);
}

console.log("\nthe scheduled path: baseline, one verified send, restart, disable");
{
  const w = world();
  comment(w, A, w.t - 3_600_000);
  const r = repliesRuntime(deps(w), TEST);
  const on = await r.enable({ pageId: PAGE, postIds: [POST] });
  check("enable: proved now, on, generation 1", on.ok === true && on.gen === 1 && on.since === w.t, on);
  check("…only readings sent to prove it", w.page.inputs().length === 0 && w.page.f.sent.every((x) => x.method === "Runtime.evaluate"));
  const since = w.t;
  check("…due now", r.wake() === w.t);

  w.t += 60_000;
  const readsBefore = w.page.f.made.read;
  const pf = await r.preflight();
  check("preflight while on: no-send, the probe is the configured page, the listing reads one item", pf.noSend === true && pf.pageMatches === true && (pf.list as { items: number }).items === 1, pf);
  check("…two fresh reads, no input, no draft, the schedule untouched", w.page.f.made.read === readsBefore + 2 && w.page.inputs().length === 0 && w.asks.length === 0 && schedRows(w.sql).length === 0, schedRows(w.sql));

  const b = await r.tick();
  check("first wake: the baseline, of the backlog comment; nothing drafted or sent", b?.outcome === "baseline" && (b as RunRecord).count === 1 && w.asks.length === 0 && w.page.sends() === 0, b);
  check("…next wake a period on", r.wake() === w.t + EVERY_MS);
  const touched = w.page.touched();
  check("a tick before then: nothing, and nothing asked of the browser", (await r.tick()) === null && w.page.touched() === touched);

  w.t += 2 * 60_000;
  comment(w, B);
  w.t += EVERY_MS - 2 * 60_000;
  const madeSend = w.page.f.made.send;
  const v = await r.tick();
  check("second wake: the new comment, verified", v?.outcome === "verified" && (v as RunRecord).commentId === B, v);
  check("…one Send press, one typing, one reload; Reply pressed once", w.page.sends() === 1 && w.page.inputs().filter((x) => x.method === "Input.insertText").length === 1 && w.page.inputs().filter((x) => x.method === "Page.reload").length === 1, w.page.inputs().map((x) => [x.method, x.params.type]));
  check("…the reply under B is the draft, the page's own", same((w.page.f.replies.get(B) ?? []).map((x) => [x.parent, x.text, x.own]), [[B, DRAFT, true]]));
  check("…the backlog comment never replied to", !w.page.f.replies.has(A) && !claims(w.sql, OWNER).some((c) => c.commentId === A));
  check("…the send had fresh deps of its own", w.page.f.made.send === madeSend + 1);
  check("…the drafter asked once, the fixed instruction and the comment's words as JSON", w.asks.length === 1 && w.asks[0]![0] === REPLY_INSTRUCTIONS && same(Object.keys(JSON.parse(String(w.asks[0]![1]))), ["comment"]));

  const s = r.status();
  const first = s.firstRun as RunRecord;
  check("status: on, saved scope, the first run since enabling is the baseline, one verified claim", s.active === true && same(s.config, { enabled: true, pageId: PAGE, postIds: [POST], since, gen: 1 }) && first?.outcome === "baseline" && (s.claims as Record<string, number>).verified === 1 && same(s.open, []), s);
  check("…its schedule and how to stop it", (s.schedule as { nextWake: number; everyMs: number }).nextWake === w.t + EVERY_MS && (s.schedule as { everyMs: number }).everyMs === EVERY_MS && same(s.stop, STOP));
  check("…and nothing told or kept holds a comment's or draft's words", !/PRIVATE|Terima/.test(JSON.stringify([s, w.reports, w.reports.map(repliesSaid)])));
  check("the owner was told of the baseline and the verified reply", w.reports.some((x) => x.outcome === "baseline") && w.reports.some((x) => x.outcome === "verified" && x.commentId === B));

  // A restart: a new runtime over the same storage.
  const r2 = repliesRuntime(deps(w), TEST);
  check("restarted: the next wake survived", r2.wake() === w.t + EVERY_MS);
  check("…a tick before it: nothing", (await r2.tick()) === null && w.page.sends() === 1);
  w.t += EVERY_MS;
  const again = await r2.tick();
  check("…when due: nothing new, B never sent again", again?.outcome === "nothing" && w.page.sends() === 1 && (w.page.f.replies.get(B) ?? []).length === 1, again);
  comment(w, C);
  w.t += EVERY_MS;
  const c = await repliesRuntime(deps(w), TEST).tick();
  check("…another restart and a new comment: that one, once", c?.outcome === "verified" && (c as RunRecord).commentId === C && w.page.sends() === 2, c);

  // A restart while a send was in flight: the claim says sending, and nothing is sent again.
  w.sql.exec("UPDATE fb_autoreply SET state = 'sending' WHERE comment_id = ?", C).toArray();
  w.t += EVERY_MS;
  const halted = await repliesRuntime(deps(w), TEST).tick();
  check("an open claim after a restart: halted, nothing sent", halted?.outcome === "halted" && w.page.sends() === 2, halted);
  check("…status lists it as open", same((repliesRuntime(deps(w), TEST).status().open as { commentId: string }[]).map((x) => x.commentId), [C]));
  w.sql.exec("UPDATE fb_autoreply SET state = 'verified' WHERE comment_id = ?", C).toArray();

  // A lease held by a run that died: busy until it ends, then runs.
  w.t += EVERY_MS;
  w.sql.exec("UPDATE fb_replies_sched SET lease_until = ?", w.t + LEASE_MS).toArray();
  check("a lease held: the wake is its end, and a tick now is nothing", r.wake() === w.t + LEASE_MS && (await r.tick()) === null);

  const off = r.disable();
  check("disable: off, no wake", off.active === false && r.wake() === null && repliesRuntime(deps(w), TEST).wake() === null);
  const t = w.page.touched();
  w.t += LEASE_MS + EVERY_MS;
  check("…a tick after: nothing, the browser and model untouched", (await r.tick()) === null && w.page.touched() === t && w.asks.length === 2);
  check("…status says so, and the claims are kept", r.status().active === false && (r.status().claims as Record<string, number>).verified === 2);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
