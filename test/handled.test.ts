// The owner's handled ledger (lib/handled.ts, routes/handled.ts, StateHost.handled*): Facebook comments the owner
// marked dealt with, by hand. The owner's alone; all or none; never evicted; "manual", never "verified".
// Plain Node, a Map for storage, nothing fetched.
import { HANDLED_MAX, TARGETS_MAX, commentIdOf, handledKey, markHandled, readLedger, type HandledEntry } from "../src/worker/lib/handled.ts";
import { StateHost, type Storage } from "../src/worker/lib/state-host.ts";
import { handleHandled } from "../src/worker/routes/handled.ts";
import { authorize } from "../src/worker/lib/auth.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown): void {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${got === undefined ? "" : ` ${JSON.stringify(got).slice(0, 300)}`}`);
  }
}

function memory(): Storage & { m: Map<string, unknown>; puts: number } {
  const m = new Map<string, unknown>();
  const s = {
    m,
    puts: 0,
    get: async <T,>(k: string) => structuredClone(m.get(k)) as T | undefined,
    put: async (k: string, v: unknown) => {
      s.puts++;
      m.set(k, structuredClone(v));
    },
    delete: async (k: string) => m.delete(k),
    list: async <T,>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
  };
  return s;
}

const A = "1234567890123456";
const B = "9876543210987654";
const C = "55555";
const idOf = (t: unknown) => {
  const r = commentIdOf(t);
  return "id" in r ? r.id : null;
};
const KEY = "handled:facebook:owner";
const entry = (id: string, notedAt: number): HandledEntry => ({ id, status: "manual", notedAt });
/** Whether it threw, or its promise was refused. */
const refused = async (fn: () => unknown): Promise<boolean> => {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
};

/** What storage might hold under a ledger's key that is not a ledger this code wrote. Each has comment A in it, or nothing. */
const CORRUPT: readonly (readonly [string, unknown])[] = [
  ["null", null],
  ["one entry, not a list of them", entry(A, 1)],
  ["text", "x"],
  ["a number", 5],
  ["a list with null in it", [entry(A, 1), null]],
  ["a list with a number in it", [entry(A, 1), 5]],
  ["a list with a list in it", [entry(A, 1), [B, "manual", 1]]],
  ["a list with an ID that is not a comment's", [entry(A, 1), { id: "abc", status: "manual", notedAt: 1 }]],
  ["a list with an ID kept as a number", [entry(A, 1), { id: 9876543210, status: "manual", notedAt: 1 }]],
  ["a list with a leading-zero ID", [entry(A, 1), { id: `0${B}`, status: "manual", notedAt: 1 }]],
  ["a list with no ID in an entry", [entry(A, 1), { status: "manual", notedAt: 1 }]],
  ["a list with a status of verified", [{ id: A, status: "verified", notedAt: 1 }]],
  ["a list with a status of posted", [entry(B, 1), { id: A, status: "posted", notedAt: 1 }]],
  ["a list with no status in an entry", [{ id: A, notedAt: 1 }]],
  ["a list with an extra field in an entry", [{ id: A, status: "manual", notedAt: 1, verified: true }]],
  ["a list with a field renamed in an entry", [{ id: A, status: "manual", at: 1 }]],
  ["a list with a time kept as text", [{ id: A, status: "manual", notedAt: "1" }]],
  ["a list with a time that is not a number", [{ id: A, status: "manual", notedAt: NaN }]],
  ["a list with a time without end", [{ id: A, status: "manual", notedAt: Infinity }]],
  ["a list with a time before any", [{ id: A, status: "manual", notedAt: -1 }]],
  ["a list with a time in fractions", [{ id: A, status: "manual", notedAt: 1.5 }]],
  ["a list with no time in an entry", [{ id: A, status: "manual" }]],
  ["a list with a null time", [{ id: A, status: "manual", notedAt: null }]],
  ["a list with one comment twice", [entry(A, 1), entry(B, 2), entry(A, 3)]],
  [`a list of more than ${HANDLED_MAX}`, [entry(A, 0), ...Array.from({ length: HANDLED_MAX }, (_, i) => entry(String(100000 + i), i))]],
];

console.log("which comment a target names");
{
  check("a numeric ID", idOf(A) === A);
  check("…with spaces around it", idOf(`  ${A}\n`) === A);
  check("5 digits, and 25", idOf("12345") === "12345" && idOf("1".repeat(25)) === "1".repeat(25));
  check("a post's link with comment_id", idOf(`https://www.facebook.com/somepage/posts/111222333?comment_id=${A}`) === A);
  check("permalink.php, among other parameters", idOf(`https://www.facebook.com/permalink.php?story_fbid=1&id=2&comment_id=${A}&notif_t=x`) === A);
  check("m. and the bare domain", idOf(`https://m.facebook.com/story.php?comment_id=${A}`) === A && idOf(`https://facebook.com/x?comment_id=${A}`) === A);
  check("the same comment by link and by ID: one key", idOf(`https://WWW.Facebook.com/x?comment_id=${A}#frag`) === idOf(A));
  for (const [what, t] of [
    ["nothing", ""],
    ["only spaces", "   "],
    ["a JSON number, which can lose digits", 1234567890123456],
    ["null", null],
    ["an object", { id: A }],
    ["4 digits", "1234"],
    ["26 digits", "1".repeat(26)],
    ["a leading zero", `0${A}`],
    ["a sign", `+${A}`],
    ["digits with a letter", `${A}a`],
    ["a Graph-style pair", `111222_${A}`],
    ["words", "the comment from Aisha"],
    ["a link with no scheme", `www.facebook.com/x?comment_id=${A}`],
    ["http", `http://www.facebook.com/x?comment_id=${A}`],
    ["another site", `https://example.com/x?comment_id=${A}`],
    ["a look-alike host", `https://facebook.com.example.com/x?comment_id=${A}`],
    ["a host only ending in the name", `https://notfacebook.com/x?comment_id=${A}`],
    ["facebook.com as the user name", `https://facebook.com@example.com/x?comment_id=${A}`],
    ["a port", `https://www.facebook.com:8443/x?comment_id=${A}`],
    ["no comment_id", "https://www.facebook.com/somepage/posts/111222333"],
    ["a comment_id in the fragment only", `https://www.facebook.com/x#comment_id=${A}`],
    ["two comment_ids", `https://www.facebook.com/x?comment_id=${A}&comment_id=${B}`],
    ["a reply's link, which names two comments", `https://www.facebook.com/x?comment_id=${A}&reply_comment_id=${B}`],
    ["a comment_id that is not numeric", "https://www.facebook.com/x?comment_id=Y29tbWVudDoxMjM0NQ"],
    ["an empty comment_id", "https://www.facebook.com/x?comment_id="],
    ["too long", `https://www.facebook.com/${"x".repeat(2100)}?comment_id=${A}`],
    // URL parsing drops a tab or a line break inside a link: these two would read as comment 1234567890.
    ["a line break inside a link's comment_id", "https://www.facebook.com/x?comment_id=12345\n67890"],
    ["a tab inside a link's comment_id", "https://www.facebook.com/x?comment_id=12345\t67890"],
    ["a carriage return inside a link's host", `https://www.face\rbook.com/x?comment_id=${A}`],
    ["a line break inside a link's parameter name", `https://www.facebook.com/x?comment\n_id=${A}`],
    ["a NUL inside an ID", "12345\u000067890"],
    ["a tab inside an ID", "12345\t67890"],
    ["a delete character inside a link", `https://www.facebook.com/x?comment_id=${A}\u007f&y=1`],
  ] as const) {
    check(`refused: ${what}`, idOf(t) === null);
  }
  const ctl = commentIdOf("https://www.facebook.com/x?comment_id=12345\n67890");
  check("…a control character inside is refused as that, before the link is parsed", "error" in ctl && /control character/.test(ctl.error), ctl);
}

console.log("\nmarking, as plain data");
{
  const one = markHandled([], [A, B, A], 1000);
  check("new ones added once each, as manual, at the ledger's clock", one.ok && JSON.stringify(one.next) === JSON.stringify([{ id: A, status: "manual", notedAt: 1000 }, { id: B, status: "manual", notedAt: 1000 }]) && one.added.length === 2 && one.already.length === 0, one);
  const two = one.ok ? markHandled(one.next, [A, C], 2000) : null;
  check("one already there: reported, and left as first marked", !!two && two.ok && JSON.stringify(two.already) === JSON.stringify([A]) && JSON.stringify(two.added) === JSON.stringify([C]) && two.next[0]!.notedAt === 1000, two);
  check("an entry holds exactly id, status and notedAt", one.ok && one.next.every((e) => JSON.stringify(Object.keys(e).sort()) === '["id","notedAt","status"]'));
  check("nothing to mark: refused", !markHandled([], [], 1).ok);
  check("one bad ID among good: refused whole", !markHandled([], [A, "abc"], 1).ok && !markHandled([], [A, 12345678 as never], 1).ok);
  check(`more than ${TARGETS_MAX} at once: refused`, !markHandled([], Array.from({ length: TARGETS_MAX + 1 }, (_, i) => String(100000 + i)), 1).ok);
  const full: HandledEntry[] = Array.from({ length: HANDLED_MAX }, (_, i) => ({ id: String(100000 + i), status: "manual" as const, notedAt: i }));
  const over = markHandled(full, [A], 9);
  check("full: refused, said to be full, nothing dropped", !over.ok && over.full === true, over);
  const again = markHandled(full, ["100000"], 9);
  check("full, marking one already there: still answered", again.ok && again.added.length === 0 && again.next.length === HANDLED_MAX);
  const nearly = markHandled(full.slice(1), [A, B], 9);
  check("room for one of two: neither marked", !nearly.ok && nearly.full === true);
  check("nothing stored yet reads as an empty ledger", readLedger(undefined).length === 0 && readLedger([]).length === 0);
  const whole = [entry(A, 1), entry(B, 0)];
  check("a stored ledger reads as it was written", JSON.stringify(readLedger(whole)) === JSON.stringify(whole));
  check(`…and so does a full one, of ${HANDLED_MAX}`, readLedger(full).length === HANDLED_MAX);
  for (const [what, raw] of CORRUPT) {
    let said = "";
    try {
      readLedger(raw);
    } catch (e) {
      said = e instanceof Error ? e.message : String(e);
    }
    check(`a stored ledger that is ${what}: refused, not read as empty or in part`, /^handled ledger: /.test(said), said);
  }
  let leak = "";
  try {
    readLedger([{ id: A, status: "verified-by-someone", notedAt: 1 }]);
  } catch (e) {
    leak = e instanceof Error ? e.message : String(e);
  }
  check("…and the refusal does not repeat what was stored", leak !== "" && !leak.includes("verified-by-someone") && !leak.includes(A), leak);
  check("a ledger is kept under its person's name", handledKey("owner") === "handled:facebook:owner" && handledKey("u_ann") !== handledKey("owner"));
  let threw = false;
  try {
    handledKey("");
  } catch {
    threw = true;
  }
  check("…and never under nobody's", threw);
}

console.log("\nkept by the state host");
{
  const s = memory();
  const host = new StateHost(s, {} as never);
  const first = await host.handledMark("owner", [A, B], 1000);
  check("marked: added, and read back from storage", first.ok && first.added.length === 2 && first.count === 2 && JSON.stringify(first.items) === JSON.stringify(s.m.get("handled:facebook:owner")), first);
  check("…in one write", s.puts === 1);
  const dup = await host.handledMark("owner", [A], 5000);
  check("marked again: already, nothing written, the first time kept", dup.ok && dup.added.length === 0 && JSON.stringify(dup.already) === JSON.stringify([A]) && dup.items[0]!.notedAt === 1000 && s.puts === 1, dup);

  // A restart: a new host over the same storage.
  const later = new StateHost(s, {} as never);
  check("after a restart: still there", JSON.stringify((await later.handledList("owner")).map((e) => e.id)) === JSON.stringify([A, B]));
  const dup2 = await later.handledMark("owner", [B, C], 6000);
  check("…a mark repeated after it is still already, and a new one is added beside it", dup2.ok && JSON.stringify(dup2.already) === JSON.stringify([B]) && JSON.stringify(dup2.added) === JSON.stringify([C]) && dup2.count === 3, dup2);

  check("someone else's ledger is another ledger", (await later.handledList("u_ann")).length === 0);
  await later.handledMark("u_ann", [A], 1);
  check("…and marking in it leaves the owner's as it was", (await later.handledList("owner")).length === 3 && (await later.handledList("u_ann")).length === 1);

  const before = JSON.stringify(s.m.get("handled:facebook:owner"));
  const bad = await later.handledMark("owner", ["11111", "nope"], 7000);
  check("one bad ID among good: nothing written", !bad.ok && JSON.stringify(s.m.get("handled:facebook:owner")) === before, bad);

  check("taken back: gone", (await later.handledForget("owner", C)) === true && !(await later.handledList("owner")).some((e) => e.id === C));
  check("taken back twice: not there the second time", (await later.handledForget("owner", C)) === false);
  check("one never marked: not there", (await later.handledForget("owner", "77777")) === false && (await later.handledList("owner")).length === 2);

  // Full: refused whole, with every mark still there.
  const big = memory();
  const fullHost = new StateHost(big, {} as never);
  big.m.set("handled:facebook:owner", Array.from({ length: HANDLED_MAX }, (_, i) => ({ id: String(100000 + i), status: "manual", notedAt: i })));
  const over = await fullHost.handledMark("owner", [A], 1);
  const kept = await fullHost.handledList("owner");
  check("full: refused, nothing written, the oldest still marked", !over.ok && over.full === true && big.puts === 0 && kept.length === HANDLED_MAX && kept[0]!.id === "100000", over);
  check("…room made by hand, and it is marked", (await fullHost.handledForget("owner", "100000")) && (await fullHost.handledMark("owner", [A], 2)).ok && (await fullHost.handledList("owner")).length === HANDLED_MAX);

  // A write that did not take is an error, never a mark reported as kept.
  const lossy = memory();
  lossy.put = async () => {};
  let threw = false;
  try {
    await new StateHost(lossy, {} as never).handledMark("owner", [A], 1);
  } catch {
    threw = true;
  }
  check("a mark not there when read back: an error, not a success", threw);

  // The same for a removal: still there when read back is an error, and only "was not there" is false.
  const stuck = memory();
  stuck.m.set(KEY, [entry(A, 1), entry(B, 2)]);
  stuck.put = async () => {};
  const stuckHost = new StateHost(stuck, {} as never);
  check("a mark still there when read back after removing it: an error, not 'was not marked'", await refused(() => stuckHost.handledForget("owner", A)));
  check("…and it is still marked", (await stuckHost.handledList("owner")).some((e) => e.id === A));
  check("…while one that was never there is still plainly not there", (await stuckHost.handledForget("owner", "77777")) === false);

  // A stored value that is not a ledger: refused by every way in, and left exactly as it was.
  for (const [what, raw] of CORRUPT) {
    const c = memory();
    c.m.set(KEY, structuredClone(raw));
    const h = new StateHost(c, {} as never);
    const was = JSON.stringify(c.m.get(KEY));
    const all = [await refused(() => h.handledList("owner")), await refused(() => h.handledMark("owner", [C], 9)), await refused(() => h.handledMark("owner", [A], 9)), await refused(() => h.handledForget("owner", A)), await refused(() => h.handledForget("owner", "77777"))];
    check(`stored as ${what}: listing, marking and removing all refuse, and nothing is written`, all.every(Boolean) && c.puts === 0 && c.m.size === 1 && JSON.stringify(c.m.get(KEY)) === was, all);
  }
}

console.log("\nwho may reach /api/facebook/handled");
{
  check("the gate: the owner's, for every method", ["GET", "POST", "PUT", "PATCH", "DELETE"].every((m) => requiredScope("/api/facebook/handled", m) === "owner"));
  const SECRET = "ABCDEFGHJKLMNPQRSTUV";
  const authEnv = { JARVIS_SHARED_SECRET: SECRET } as never;
  const req = (headers: Record<string, string> = {}) => new Request("https://j.test/api/facebook/handled", { method: "POST", headers, body: JSON.stringify({ target: A }) });
  const none = await authorize(req(), authEnv);
  check("no credential: 401, before any route", !none.ok && none.response.status === 401);
  const wrong = await authorize(req({ "x-jarvis-key": "ABCDEFGHJKLMNPQRSTUW" }), authEnv);
  check("a wrong key: 401", !wrong.ok && wrong.response.status === 401);
  const unset = await authorize(req({ "x-jarvis-key": SECRET }), {} as never);
  check("no owner key set on the Worker: closed, 503", !unset.ok && unset.response.status === 503);
  const right = await authorize(req({ "x-jarvis-key": SECRET }), authEnv);
  check("the owner key: the owner", right.ok && right.principal.kind === "owner");
}

console.log("\n/api/facebook/handled");
{
  const s = memory();
  const host = new StateHost(s, {} as never);
  const env = { STATE: { idFromName: () => "j", get: () => host } } as never;
  const owner = { kind: "owner" } as never;
  const member = (id: string, role: string, first: boolean) => ({ kind: "member", id, name: id, scopes: ["*"], role, space: "s_x", session: "x", place: { first } }) as never;
  const firstPerson = member("u_first", "admin", true);
  const otherAdmin = member("u_ann", "admin", false);
  const adult = member("u_sam", "adult", false);
  const demoted = member("u_first", "adult", true);
  const device = { kind: "device", id: "d_glass", name: "Glasses", scopes: ["*"] } as never;
  const annsDevice = { kind: "device", id: "d_ann", name: "Ann's Mac", scopes: ["*"], owner: "u_ann" } as never;
  const call = async (p: never, method: string, body?: unknown, q = "", envFor: never = env) => {
    const r = await handleHandled(new Request(`https://j.test/api/facebook/handled${q}`, { method, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }), envFor, p);
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const stored = () => JSON.stringify(s.m.get("handled:facebook:owner") ?? null);

  for (const [what, p] of [
    ["another admin of the family", otherAdmin],
    ["a member", adult],
    ["the first person, no longer an admin", demoted],
    ["the owner's own device, holding everything", device],
    ["a member's device", annsDevice],
  ] as const) {
    const got = [await call(p, "GET"), await call(p, "POST", { target: A }), await call(p, "DELETE", undefined, `?target=${A}`)];
    check(`${what}: 403 for reading, marking and removing`, got.every((r) => r.status === 403), got.map((r) => r.status));
  }
  check("…and none of them wrote anything, to any ledger", s.m.size === 0 && s.puts === 0, [...s.m.keys()]);

  const empty = await call(owner, "GET");
  check("the owner key, GET: an empty ledger and its bound", empty.status === 200 && JSON.stringify(empty.body.items) === "[]" && empty.body.count === 0 && empty.body.max === HANDLED_MAX, empty);

  const made = await call(owner, "POST", { target: `https://www.facebook.com/somepage/posts/1?comment_id=${A}` });
  const item = (made.body.items as HandledEntry[] | undefined)?.[0];
  check("POST a link: 201, its numeric ID marked manual, as storage holds it", made.status === 201 && JSON.stringify(made.body.added) === JSON.stringify([A]) && item?.id === A && item.status === "manual" && typeof item.notedAt === "number" && stored() === JSON.stringify([item]), made);
  check("…and nothing in the answer or the ledger says verified or posted", !/verif|posted/i.test(JSON.stringify(made.body)) && !/verif|posted/i.test(stored()));

  const dup = await call(owner, "POST", { target: A });
  check("POST the same comment by its ID: 200, already, nothing changed", dup.status === 200 && JSON.stringify(dup.body.already) === JSON.stringify([A]) && (dup.body.added as unknown[]).length === 0 && (dup.body.items as HandledEntry[])[0]!.notedAt === item?.notedAt && s.puts === 1, dup);

  const byFirst = await call(firstPerson, "POST", { targets: [B, A] });
  check("the first person, signed in: the same ledger, the owner's", byFirst.status === 201 && JSON.stringify(byFirst.body.added) === JSON.stringify([B]) && JSON.stringify(byFirst.body.already) === JSON.stringify([A]) && byFirst.body.count === 2 && [...s.m.keys()].join() === "handled:facebook:owner", byFirst);

  const before = stored();
  for (const [what, body] of [
    ["not JSON", "{nope"],
    ["an array", [A]],
    ["no target", {}],
    ["an empty list", { targets: [] }],
    ["target and targets together", { target: A, targets: [B] }],
    ["a number for an ID", { target: 1234567890123456 }],
    ["a link elsewhere", { target: `https://example.com/?comment_id=${C}` }],
    ["a reply's link", { target: `https://www.facebook.com/x?comment_id=${C}&reply_comment_id=${A}` }],
    ["one bad target among good", { targets: [C, "not a comment"] }],
    ["too many at once", { targets: Array.from({ length: TARGETS_MAX + 1 }, (_, i) => String(200000 + i)) }],
    ["a person named in the body", { person: "u_ann", who: "u_ann" }],
  ] as const) {
    const r = await call(owner, "POST", body);
    check(`POST ${what}: 400, nothing marked`, r.status === 400 && stored() === before, r);
  }
  const named = await call(owner, "POST", { target: C, person: "u_ann", by: "u_ann", status: "posted", verified: true });
  const cItem = (JSON.parse(stored()) as HandledEntry[]).find((e) => e.id === C);
  check("a person or a status given in the body is not taken: the owner's ledger, manual", named.status === 201 && [...s.m.keys()].join() === "handled:facebook:owner" && JSON.stringify(Object.keys(cItem ?? {}).sort()) === '["id","notedAt","status"]' && cItem?.status === "manual", cItem);

  const oneYes = await call(owner, "GET", undefined, `?target=${encodeURIComponent(`https://m.facebook.com/story.php?comment_id=${B}`)}`);
  check("GET ?target=: one comment, marked", oneYes.status === 200 && oneYes.body.id === B && oneYes.body.handled === true && (oneYes.body.item as HandledEntry).status === "manual", oneYes);
  const oneNo = await call(owner, "GET", undefined, "?target=77777");
  check("GET ?target= for one never marked: not handled", oneNo.status === 200 && oneNo.body.handled === false && oneNo.body.item === null, oneNo);
  check("GET ?target= that names no comment: 400", (await call(owner, "GET", undefined, "?target=abc")).status === 400 && (await call(owner, "GET", undefined, "?target=")).status === 400);

  // A link pasted into the query without encoding: what follows its first & becomes this request's own
  // parameters. Each of these once read as comment C alone; all are refused before the target is looked at.
  const marked = stored();
  const putsThen = s.puts;
  for (const [what, q] of [
    ["an unencoded reply link", `?target=https://www.facebook.com/x?comment_id=${C}&reply_comment_id=${A}`],
    ["an unencoded link with two comment_ids", `?target=https://www.facebook.com/x?comment_id=${C}&comment_id=${B}`],
    ["an unencoded link with another parameter after it", `?target=https://www.facebook.com/permalink.php?comment_id=${C}&notif_t=x`],
    ["target given twice", `?target=${C}&target=${B}`],
    ["the same target given twice", `?target=${C}&target=${C}`],
    ["a stray parameter beside target", `?target=${C}&person=u_ann`],
    ["a stray parameter before target", `?x=1&target=${C}`],
    ["a parameter that is not target", `?comment_id=${C}`],
    ["a stray parameter with no value", `?target=${C}&y`],
  ] as const) {
    const got = await call(owner, "GET", undefined, q);
    check(`GET ${what}: 400, no comment answered for`, got.status === 400 && !("handled" in got.body) && !("id" in got.body) && !("items" in got.body) && /URL-encoded/.test(String(got.body.error)), got);
    const gone = await call(owner, "DELETE", undefined, q);
    check(`DELETE ${what}: 400, nothing removed`, gone.status === 400 && /URL-encoded/.test(String(gone.body.error)) && stored() === marked && s.puts === putsThen, gone);
  }
  const encodedReply = `?target=${encodeURIComponent(`https://www.facebook.com/x?comment_id=${C}&reply_comment_id=${A}`)}`;
  check("an encoded reply link: 400 for GET and DELETE, as it names two comments", (await call(owner, "GET", undefined, encodedReply)).status === 400 && (await call(owner, "DELETE", undefined, encodedReply)).status === 400 && stored() === marked);
  const ctlQuery = `?target=${encodeURIComponent("https://www.facebook.com/x?comment_id=55\n555")}`;
  check("a line break inside the target: 400 for GET and DELETE, not comment 55555", (await call(owner, "GET", undefined, ctlQuery)).status === 400 && (await call(owner, "DELETE", undefined, ctlQuery)).status === 400 && stored() === marked);
  check("POST a link with a line break inside its comment_id: 400, nothing marked", (await call(owner, "POST", { target: "https://www.facebook.com/x?comment_id=66\n666" })).status === 400 && stored() === marked);
  const rawOne = await call(owner, "GET", undefined, `?target=https://m.facebook.com/story.php?comment_id=${C}`);
  check("an unencoded link that lost nothing (one parameter of its own): still answered", rawOne.status === 200 && rawOne.body.id === C && rawOne.body.handled === true, rawOne);

  const D = "66666";
  await call(owner, "POST", { target: D });
  const byLink = await call(owner, "DELETE", undefined, `?target=${encodeURIComponent(`https://www.facebook.com/somepage/posts/1?story=2&comment_id=${D}&notif_t=x`)}`);
  check("DELETE by an encoded link: that comment's mark taken back, the others kept", byLink.status === 200 && byLink.body.id === D && stored() === marked, byLink);

  check("DELETE: the mark taken back", (await call(owner, "DELETE", undefined, `?target=${C}`)).status === 200 && !(JSON.parse(stored()) as HandledEntry[]).some((e) => e.id === C));
  const stale = await call(owner, "DELETE", undefined, `?target=${C}`);
  check("DELETE again, the mark already gone: 404, nothing removed", stale.status === 404 && (JSON.parse(stored()) as HandledEntry[]).length === 2, stale);
  check("DELETE one never marked: 404", (await call(owner, "DELETE", undefined, "?target=77777")).status === 404);
  check("DELETE with no target, or one that names no comment: 400", (await call(owner, "DELETE")).status === 400 && (await call(owner, "DELETE", undefined, "?target=abc")).status === 400 && (JSON.parse(stored()) as HandledEntry[]).length === 2);
  check("PUT and PATCH: 405", (await call(owner, "PUT", { target: A })).status === 405 && (await call(owner, "PATCH", { target: A })).status === 405);

  // A restart: a new host over the same storage, reached the same way.
  const env2 = { STATE: { idFromName: () => "j", get: () => new StateHost(s, {} as never) } } as never;
  const after = await call(owner, "GET", undefined, "", env2);
  check("after a restart: the same marks", after.status === 200 && JSON.stringify((after.body.items as HandledEntry[]).map((e) => e.id)) === JSON.stringify([A, B]), after);
  const puts = s.puts;
  const redo = await call(owner, "POST", { targets: [A, B] }, "", env2);
  check("…and marking them again is already, with nothing written", redo.status === 200 && (redo.body.added as unknown[]).length === 0 && (redo.body.already as unknown[]).length === 2 && s.puts === puts, redo);

  // Full: said so, and every mark kept.
  const big = memory();
  big.m.set("handled:facebook:owner", Array.from({ length: HANDLED_MAX }, (_, i) => ({ id: String(100000 + i), status: "manual", notedAt: i })));
  const envFull = { STATE: { idFromName: () => "j", get: () => new StateHost(big, {} as never) } } as never;
  const over = await call(owner, "POST", { target: A }, "", envFull);
  check("full: 409, nothing marked, nothing dropped", over.status === 409 && big.puts === 0 && (big.m.get("handled:facebook:owner") as unknown[]).length === HANDLED_MAX, over);

  check("no state object: 503", (await call(owner, "GET", undefined, "", {} as never)).status === 503);

  // A removal that did not take is an error (a 500 from index.ts), never the 404 of a comment that was not marked.
  const stuck = memory();
  stuck.m.set(KEY, [entry(A, 1), entry(B, 2)]);
  stuck.put = async () => {};
  const envStuck = { STATE: { idFromName: () => "j", get: () => new StateHost(stuck, {} as never) } } as never;
  check("DELETE whose removal did not take: an error, not 404", await refused(() => call(owner, "DELETE", undefined, `?target=${A}`, envStuck)));
  const absent = await call(owner, "DELETE", undefined, "?target=77777", envStuck);
  check("…while DELETE of one never marked is still 404 there", absent.status === 404 && absent.body.id === "77777", absent);
  const still = await call(owner, "GET", undefined, `?target=${A}`, envStuck);
  check("…and the comment is still reported handled", still.status === 200 && still.body.handled === true, still);

  // A stored value that is not a ledger: no answer is made from it, and it is not written over.
  for (const [what, raw] of CORRUPT) {
    const c = memory();
    c.m.set(KEY, structuredClone(raw));
    const envC = { STATE: { idFromName: () => "j", get: () => new StateHost(c, {} as never) } } as never;
    const was = JSON.stringify(c.m.get(KEY));
    const all = [
      await refused(() => call(owner, "GET", undefined, "", envC)),
      await refused(() => call(owner, "GET", undefined, `?target=${A}`, envC)),
      await refused(() => call(owner, "POST", { target: C }, "", envC)),
      await refused(() => call(owner, "POST", { target: A }, "", envC)),
      await refused(() => call(owner, "DELETE", undefined, `?target=${A}`, envC)),
      await refused(() => call(firstPerson, "GET", undefined, "", envC)),
    ];
    check(`stored as ${what}: GET, POST and DELETE give no answer from it, and nothing is written`, all.every(Boolean) && c.puts === 0 && JSON.stringify(c.m.get(KEY)) === was, all);
  }
  // What a request can still be told without reading the ledger is still told.
  const broken = memory();
  broken.m.set(KEY, null);
  const envBroken = { STATE: { idFromName: () => "j", get: () => new StateHost(broken, {} as never) } } as never;
  check("over a damaged ledger, a bad request is still a 400 and a stranger still a 403", (await call(owner, "GET", undefined, "?target=abc", envBroken)).status === 400 && (await call(owner, "DELETE", undefined, `?target=${A}&target=${B}`, envBroken)).status === 400 && (await call(otherAdmin, "GET", undefined, "", envBroken)).status === 403 && broken.puts === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
