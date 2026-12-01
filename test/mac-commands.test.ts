// Commands run in the background on a person's Mac (src/worker/lib/mac-commands.ts, routes/computer.ts): kept by handle,
// dropped when the Mac surely did not start one, said to have ended only by the Mac it went to, once; and the alert, written
// by code, with nothing the command printed. Stand-ins throughout: invented people, Macs and commands.
import { END_HOWS, HANDLE, KEEP_MS, MAX_KEPT, MacCommands, endAlert, handleOf, spanOf, type MacCommand } from "../src/worker/lib/mac-commands.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";
import { handleComputer } from "../src/worker/routes/computer.ts";
import type { Principal } from "../src/worker/lib/auth.ts";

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
const T = 1_800_000_000_000;
const MAC = "u_ann~d_mac1";
const storage = () => {
  const m = new Map<string, unknown>();
  return {
    m,
    get: async <V,>(k: string) => (m.has(k) ? (structuredClone(m.get(k)) as V) : undefined),
    put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
    delete: async (k: string) => m.delete(k),
    list: async <V,>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as V])),
  };
};
const ok = (text = "Started") => ({ ok: true, text, image: null });

console.log("a handle");
check("c and 12 hex digits, new each time", HANDLE.test(handleOf()) && handleOf() !== handleOf());
check("never a path", !HANDLE.test("c../../etc/x") && !HANDLE.test("c0123456789ab/") && !HANDLE.test("C0123456789AB"));

console.log("\nstarting one");
{
  const s = storage();
  const cmds = new MacCommands(s);
  const c = await cmds.begin("u_ann", MAC, "Office Mac", "x".repeat(400), T);
  check("kept before the Mac is asked: unconfirmed, theirs, that Mac's, the command cut to 300", c.person === "u_ann" && c.who === MAC && c.name === "Office Mac" && c.text.length === 300 && !c.confirmed && !c.end && s.m.has(`maccmd:${c.id}`), c);
  check("the Mac said it started it: confirmed, its handle", JSON.stringify(await cmds.started(c.id, ok())) === JSON.stringify({ handle: c.id }) && (await cmds.mine("u_ann", T))[0]!.confirmed);

  const off = await cmds.begin("u_ann", MAC, "Office Mac", "tar czf b.tgz big", T);
  check("not reached: dropped, and said so", /Office Mac did not answer/.test(String(await cmds.started(off.id, "offline"))) && !s.m.has(`maccmd:${off.id}`));
  const old = await cmds.begin("u_ann", MAC, "Office Mac", "tar czf b.tgz big", T);
  check("its app too old: dropped, said as old", (await cmds.started(old.id, "old")) === "old" && !s.m.has(`maccmd:${old.id}`));
  const no = await cmds.begin("u_ann", MAC, "Office Mac", "tar czf b.tgz big", T);
  check("refused by the Mac: dropped, in its words", (await cmds.started(no.id, { ok: false, text: "3 commands are running for Jarvis already.", image: null })) === "3 commands are running for Jarvis already." && !s.m.has(`maccmd:${no.id}`));
  const late = await cmds.begin("u_ann", MAC, "Office Mac", "brew upgrade", T);
  const said = await cmds.started(late.id, "late");
  check("sent, but no answer in time: kept unconfirmed, its report will find it", typeof said === "string" && said.includes(late.id) && s.m.has(`maccmd:${late.id}`) && !(await s.get<MacCommand>(`maccmd:${late.id}`))!.confirmed, said);

  const quick = await cmds.begin("u_ann", MAC, "Office Mac", "true", T);
  await cmds.ended(MAC, quick.id, { how: "exit", code: 0, ms: 10 }, T + 5);
  const after = await cmds.started(quick.id, ok());
  const kept = await s.get<MacCommand>(`maccmd:${quick.id}`);
  check("its report came before its start's answer: kept as it ended, neither dropped nor reset", JSON.stringify(after) === JSON.stringify({ handle: quick.id }) && kept?.end?.how === "exit" && kept.end.at === T + 5, kept);
  const quick2 = await cmds.begin("u_ann", MAC, "Office Mac", "true", T);
  await cmds.ended(MAC, quick2.id, { how: "exit", code: 0, ms: 10 }, T + 5);
  check("…even when its start's answer was lost", typeof (await cmds.started(quick2.id, "offline")) === "object" && s.m.has(`maccmd:${quick2.id}`));
}

console.log("\nits end");
{
  const cmds = new MacCommands(storage());
  const c = await cmds.begin("u_ann", MAC, "Office Mac", "brew upgrade", T);
  await cmds.started(c.id, ok());
  check("from another Mac: not taken", (await cmds.ended("u_ann~d_mac2", c.id, { how: "exit", code: 0, ms: 1 }, T)) === null);
  check("from another person's Mac of the same id: not taken", (await cmds.ended("u_bob~d_mac1", c.id, { how: "exit", code: 0, ms: 1 }, T)) === null);
  check("for a handle nobody keeps: not taken", (await cmds.ended(MAC, "c000000000000", { how: "exit", code: 0, ms: 1 }, T)) === null);
  const first = await cmds.ended(MAC, c.id, { how: "exit", code: 2, ms: 90_000 }, T + 90_000);
  check("the first: the record, with how it ended", first?.end?.how === "exit" && first.end.code === 2 && first.end.ms === 90_000 && first.end.at === T + 90_000, first);
  check("a second: not taken, once only", (await cmds.ended(MAC, c.id, { how: "stopped", code: null, ms: 1 }, T + 99_000)) === null && (await cmds.mine("u_ann", T + 99_000))[0]!.end?.how === "exit");
}

console.log("\nits alert, written by code");
{
  const base: MacCommand = { id: "c0123456789ab", person: "u_ann", who: MAC, name: "Office Mac", text: "brew upgrade", at: T, confirmed: true };
  const a = endAlert({ ...base, end: { at: T + 1, how: "exit", code: 0, ms: 125 * 60_000 } }, T + 1)!;
  check("from a program (api), for its person, titled with the Mac, the command quoted, how and how long: nothing else", a.source === "api" && a.for === "u_ann" && a.title === "Office Mac" && a.text === "“brew upgrade” finished, after 2 hours 5 minutes.", a);
  check("the first person's: for nobody else (no `for`)", endAlert({ ...base, person: "owner", end: { at: T, how: "exit", code: 0, ms: 1000 } }, T)!.for === undefined);
  const long = endAlert({ ...base, text: "y".repeat(300), end: { at: T, how: "exit", code: 1, ms: 1000 } }, T)!;
  check("the command cut to 120", long.text === `“${"y".repeat(119)}…” failed with exit code 1, after 1 second.`, long.text);
  const said = (how: (typeof END_HOWS)[number], code: number | null) => endAlert({ ...base, end: { at: T, how, code, ms: 45_000 } }, T)?.text ?? null;
  check("stopped on the Mac, out of time, ended while the app was closed: each in words", said("stopped", null) === "“brew upgrade” was stopped on the Mac, after 45 seconds." && /reached its limits on the Mac \(6 hours, or a 200 MB log\) and was ended/.test(said("cap", null)!) && /ended while the Jarvis app there was closed; how is not known/.test(said("lost", null)!));
  check("stopped as they asked: none, they were told in their own turn", said("asked", null) === null);
  check("how long, in words", spanOf(0) === "0 seconds" && spanOf(60_000) === "1 minute" && spanOf(3_600_000) === "1 hour" && spanOf(6 * 3_600_000 + 60_000) === "6 hours 1 minute");
}

console.log("\nwhat is kept, and forgotten");
{
  const s = storage();
  const cmds = new MacCommands(s);
  const a = await cmds.begin("u_ann", MAC, "Office Mac", "one", T);
  const b = await cmds.begin("u_ann", "u_ann~d_mac2", "Home Mac", "two", T + 1);
  await cmds.begin("u_bob", "u_bob~d_air", "Bob's Air", "three", T + 2);
  const mine = await cmds.mine("u_ann", T + 3);
  check("only theirs, newest first", mine.map((c) => c.id).join() === [b.id, a.id].join(), mine);
  check("past a week: dropped", (await cmds.mine("u_ann", T + KEEP_MS + 1)).length === 0 && ![...s.m.keys()].some((k) => k.endsWith(a.id)));
  const many = new MacCommands(storage());
  for (let i = 0; i < MAX_KEPT + 3; i++) await many.begin("u_ann", MAC, "Office Mac", `n${i}`, T + i);
  const kept = await many.mine("u_ann", T + 100);
  check(`no more than ${MAX_KEPT} of theirs, the newest`, kept.length === MAX_KEPT && kept[0]!.text === `n${MAX_KEPT + 2}` && kept.at(-1)!.text === "n3");

  const f = new MacCommands(storage());
  await f.begin("u_ann", MAC, "Office Mac", "one", T);
  await f.begin("u_ann", "u_ann~d_mac2", "Home Mac", "two", T);
  await f.begin("u_bob", "u_bob~d_air", "Bob's Air", "three", T);
  await f.forgetMac(MAC);
  check("a Mac revoked: its own go, no other's", (await f.mine("u_ann", T)).map((c) => c.text).join() === "two" && (await f.mine("u_bob", T)).length === 1);
  await f.forget("u_ann");
  check("someone who left: theirs go, no one else's", (await f.mine("u_ann", T)).length === 0 && (await f.mine("u_bob", T)).length === 1);
}

console.log("\nthe Mac's report (routes/computer.ts)");
{
  const heard: unknown[][] = [];
  let taken = true;
  const state = { macCommandEnded: async (...a: unknown[]) => (heard.push(a), taken) };
  const env = { STATE: { idFromName: () => "j", get: () => state } } as never;
  const mac: Principal = { kind: "device", id: "d_mac1", name: "Office Mac", scopes: ["alerts", "computer"], owner: "u_ann" } as Principal;
  const URL_ = "https://j.test/api/v1/computer/command";
  const post = (body: unknown, who: Principal = mac, method = "POST") =>
    handleComputer(new Request(URL_, method === "POST" ? { method, body: typeof body === "string" ? body : JSON.stringify(body) } : { method }), env, new URL(URL_), who);
  const good = { id: "c0123456789ab", how: "exit", code: 0, ms: 5_000 };
  check("a person's own session: 403", (await post(good, { kind: "owner" } as Principal))?.status === 403 && !heard.length);
  check("GET: 405", (await post(null, mac, "GET"))?.status === 405);
  const bad = [{ ...good, id: "../../x" }, { ...good, id: "c0123" }, { ...good, how: "done" }, { ...good, code: 256 }, { ...good, code: 1.5 }, { ...good, code: "0" }, { ...good, ms: -1 }, { ...good, ms: 31 * 86_400_000 }];
  const codes = await Promise.all(bad.map(async (b) => (await post(b))?.status));
  check("a bad handle, how, code or ms: 400, nothing asked", codes.every((c) => c === 400) && !heard.length, codes);
  check("a body over 1 KB: 400", (await post({ ...good, pad: "x".repeat(1_100) }))?.status === 400 && !heard.length);
  taken = false;
  check("one nobody waits on from this Mac: 404", (await post(good))?.status === 404);
  taken = true;
  const r = await post({ ...good, code: null, how: "lost", extra: "ignored" });
  check("taken: ok, as that Mac, with only how it ended", r?.status === 200 && JSON.stringify(heard.at(-1)) === JSON.stringify(["u_ann~d_mac1", "c0123456789ab", { how: "lost", code: null, ms: 5_000 }]), heard.at(-1));
  check("its path needs computer, exactly", requiredScope("/api/v1/computer/command", "POST") === "computer" && requiredScope("/api/v1/computer/commandx", "POST") !== "computer" && requiredScope("/api/v1/computer/command/x", "POST") !== "computer");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
