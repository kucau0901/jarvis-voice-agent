// Pinned Mac commands (lib/mac-pins.ts, routes/routines.ts handleMacPins): a person's exact commands for one of their
// Macs, kept by their own hand, one line of plain characters, never changed once kept; and never a device's.
import { MAX_PINS, MacPins, pinProblem } from "../src/worker/lib/mac-pins.ts";
import { isPersonWho } from "../src/worker/lib/context.ts";
import { handleMacPins } from "../src/worker/routes/routines.ts";
import type { Storage } from "../src/worker/lib/state-host.ts";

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

function memory(): Storage & { m: Map<string, unknown> } {
  const m = new Map<string, unknown>();
  return {
    m,
    get: async <T,>(k: string) => structuredClone(m.get(k)) as T | undefined,
    put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
    delete: async (k: string) => m.delete(k),
    list: async <T,>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
  };
}

console.log("what may be pinned");
{
  check("a plain command", pinProblem("df -h /Volumes/Data") === null);
  check("an ssh to another machine", pinProblem("ssh -i ~/.ssh/k admin@nas.example.com docker ps") === null);
  check("1,000 characters", pinProblem("x".repeat(1000)) === null);
  for (const [what, text] of [
    ["empty", ""],
    ["only spaces", "   "],
    ["1,001 characters", "x".repeat(1001)],
    ["a second line", "ls\nrm -rf ~"],
    ["a tab", "ls\t-la"],
    ["a carriage return", "ls\r"],
    ["a right-to-left override (U+202E)", "ls ‮ fr- mr"],
    ["a zero-width space (U+200B)", "ls​ -la"],
    ["a left-to-right isolate (U+2066)", "ls ⁦x"],
    ["a tag character (U+E0041)", "ls \u{E0041}"],
    ["a leading byte-order mark", "﻿ls -la"],
    ["a look-alike letter (fullwidth l)", "ｌs"],
  ] as const) {
    check(`refused: ${what}`, pinProblem(text) !== null);
  }
}

console.log("\nwho is a person");
{
  for (const who of ["owner", "voice", "u_ab12cd34ef"]) check(`${who}: a person`, isPersonWho(who));
  for (const who of ["d_1234abcd", "u_ab12cd34ef~d_1234abcd", "", "habit"]) check(`${JSON.stringify(who)}: not`, !isPersonWho(who));
}

console.log("\nkept");
{
  const s = memory();
  const pins = new MacPins(s);
  const base = { mac: "d_office", macName: "Office Mac", from: "hand" as const };
  const reads = await pins.add("owner", { ...base, name: "Disk", text: "df -h /", effect: "reads" }, "owner", 1000);
  check("a reads pin: routines may run it, an hour apart, kept as given", typeof reads !== "string" && reads.routines === true && reads.gapMin === 60 && reads.text === "df -h /" && /^mp_[0-9a-z]{10}$/.test(reads.id) && reads.by === "owner" && reads.createdAt === 1000, reads);
  const changes = await pins.add("owner", { ...base, name: "Update", text: "brew upgrade", effect: "changes" }, "owner", 1000);
  check("a changes pin: not routines' until they say", typeof changes !== "string" && changes.routines === false, changes);
  check("named by its text when not named", typeof (await pins.add("owner", { ...base, text: "uptime", effect: "reads" }, "owner", 1)) !== "string" && (await pins.of("owner")).at(-1)!.name === "uptime");
  const n = (await pins.of("owner")).length;
  check("the same command for the same Mac: refused", typeof (await pins.add("owner", { ...base, text: "df -h /", effect: "reads" }, "owner", 1)) === "string");
  check("…for another Mac: kept", typeof (await pins.add("owner", { ...base, mac: "d_home", text: "df -h /", effect: "reads" }, "owner", 1)) !== "string");
  check("a gap under 15 minutes: refused", typeof (await pins.add("owner", { ...base, text: "a", effect: "reads", gapMin: 10 }, "owner", 1)) === "string");
  check("a gap over a day: refused", typeof (await pins.add("owner", { ...base, text: "a", effect: "reads", gapMin: 1441 }, "owner", 1)) === "string");
  check("no effect said: refused", typeof (await pins.add("owner", { ...base, text: "a", effect: undefined }, "owner", 1)) === "string");
  check("bidi text: refused", typeof (await pins.add("owner", { ...base, text: "ls ‮", effect: "reads" }, "owner", 1)) === "string");
  check("nothing refused was kept", (await pins.of("owner")).length === n + 1);
  for (let i = (await pins.of("owner")).length; i < MAX_PINS; i++) await pins.add("owner", { ...base, text: `echo ${i}`, effect: "reads" }, "owner", 1);
  check(`past ${MAX_PINS}: refused`, typeof (await pins.add("owner", { ...base, text: "echo more", effect: "reads" }, "owner", 1)) === "string" && (await pins.of("owner")).length === MAX_PINS);

  if (typeof changes !== "string" && typeof reads !== "string") {
    const on = await pins.change("owner", changes.id, { routines: true, name: "Update brew" });
    check("change: routines allowed, renamed; text and Mac as they were", typeof on !== "string" && on.routines && on.name === "Update brew" && on.text === "brew upgrade" && on.mac === "d_office", on);
    const marked = await pins.change("owner", reads.id, { effect: "changes" });
    check("a reads pin marked as changing things: no longer routines'", typeof marked !== "string" && marked.effect === "changes" && marked.routines === false, marked);
    const sneaky = await pins.change("owner", reads.id, { text: "rm -rf ~", mac: "d_home" } as never);
    check("a patch carrying text or a Mac changes neither", typeof sneaky !== "string" && sneaky.text === "df -h /" && sneaky.mac === "d_office");
    check("a gap out of range: refused", typeof (await pins.change("owner", reads.id, { gapMin: 5 })) === "string");
    check("one that is not there", (await pins.change("owner", "mp_0000000000", { name: "x" })) === "no such pinned command");
    check("removed", (await pins.remove("owner", reads.id)) && !(await pins.of("owner")).some((p) => p.id === reads.id) && !(await pins.remove("owner", reads.id)));
  }
  await pins.add("u_sam", { ...base, mac: "d_sam", text: "df -h", effect: "reads" }, "u_sam", 1);
  await pins.clear("owner");
  check("cleared: theirs gone, someone else's kept", (await pins.of("owner")).length === 0 && (await pins.of("u_sam")).length === 1);
}

console.log("\n/api/hub/macpins");
{
  const index = [
    { id: "d_office", name: "Office Mac", scopes: ["alerts", "computer"], hint: "", digest: "x", createdAt: 1 },
    { id: "d_ann", name: "Ann's MacBook", scopes: ["alerts", "computer"], hint: "", digest: "y", createdAt: 2, owner: "u_ann" },
  ];
  const calls: { method: string; args: unknown[] }[] = [];
  const answers: Record<string, unknown> = { macPinsOf: [], macPinRemove: true };
  const stub = new Proxy({}, {
    get: (_t, method) => (typeof method !== "string" || method === "then" ? undefined : async (...args: unknown[]) => {
      calls.push({ method, args });
      if (method === "macPinAdd") return { id: "mp_abcdefghij", ...(args[1] as object) };
      if (method === "macPinChange") return { id: args[1], ...(args[2] as object) };
      return answers[method];
    }),
  });
  const env = { STATE: { idFromName: () => "j", get: () => stub }, CONFIG: { get: async (k: string) => (k === "dev:index" ? index : null) } } as never;
  const ann = (scopes: string[]) => ({ kind: "member", id: "u_ann", name: "Ann", scopes, role: "adult", space: "s_x", session: "x" }) as never;
  const device = { kind: "device", id: "d_glass", name: "Glasses", scopes: ["*"] } as never;
  const call = async (p: never, method: string, body?: unknown, q = "") => {
    const r = await handleMacPins(new Request(`https://j.test/api/hub/macpins${q}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }), env, p);
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };

  check("a member without computer: 403", (await call(ann(["ask", "routines"]), "GET")).status === 403);
  check("a device, holding everything: 403", (await call(device, "GET")).status === 403 && (await call(device, "POST", { mac: "d_office", text: "ls", effect: "reads" })).status === 403);
  const listed = await call(ann(["computer"]), "GET");
  check("GET: their pins, and only their own Macs", listed.status === 200 && JSON.stringify(listed.body.macs) === JSON.stringify([{ id: "d_ann", name: "Ann's MacBook" }]) && calls.some((c) => c.method === "macPinsOf" && c.args[0] === "u_ann"), listed);
  calls.length = 0;
  check("POST naming someone else's Mac: 400, nothing kept", (await call(ann(["computer"]), "POST", { mac: "d_office", name: "x", text: "ls", effect: "reads" })).status === 400 && !calls.some((c) => c.method === "macPinAdd"));
  check("POST with bidi text: 400, nothing kept", (await call(ann(["computer"]), "POST", { mac: "d_ann", name: "x", text: "ls ‮", effect: "reads" })).status === 400 && !calls.some((c) => c.method === "macPinAdd"));
  const made = await call(ann(["computer"]), "POST", { mac: "d_ann", macName: "Forged", name: "Disk", text: "df -h", effect: "reads" });
  const add = calls.find((c) => c.method === "macPinAdd");
  check("POST: 201, kept by hand under their own person, by them, with the Mac's own name", made.status === 201 && add?.args[0] === "u_ann" && (add.args[1] as { macName: string; from: string }).macName === "Ann's MacBook" && (add.args[1] as { from: string }).from === "hand" && add.args[2] === "u_ann" && typeof add.args[3] === "number", add);
  check("PATCH with text: 400", (await call(ann(["computer"]), "PATCH", { id: "mp_abcdefghij", text: "rm -rf ~" })).status === 400);
  check("PATCH with a Mac: 400", (await call(ann(["computer"]), "PATCH", { id: "mp_abcdefghij", mac: "d_ann" })).status === 400);
  check("PATCH routines: passed on", (await call(ann(["computer"]), "PATCH", { id: "mp_abcdefghij", routines: true })).status === 200 && calls.some((c) => c.method === "macPinChange" && c.args[0] === "u_ann"));
  check("DELETE: removed", (await call(ann(["computer"]), "DELETE", undefined, "?id=mp_abcdefghij")).status === 200 && calls.some((c) => c.method === "macPinRemove" && c.args[1] === "mp_abcdefghij"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
