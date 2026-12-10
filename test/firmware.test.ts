// The wall panels' firmware (src/worker/lib/firmware.ts, routes/firmware.ts):
// what is taken as a build of theirs, which of those kept is the latest, and
// what a panel downloads. The files are made up (test/fake-firmware.ts): no real
// build is in the repository.
import { firmwareIn, FirmwareStore, MAX_FIRMWARE, type Firmware } from "../src/worker/lib/firmware.ts";
import { handleFirmware } from "../src/worker/routes/firmware.ts";
import { handleV1 } from "../src/worker/routes/v1.ts";
import { Move } from "../src/worker/lib/move.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";
import { sha256Hex } from "../src/worker/lib/devices.ts";
import { build } from "./fake-firmware.ts";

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

/** Storage as the object's is: what is kept is a copy, listed in order of its keys. */
function fakeStorage() {
  const m = new Map<string, unknown>();
  return {
    get: async <T,>(k: string) => structuredClone(m.get(k)) as T | undefined,
    put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
    delete: async (k: string) => m.delete(k),
    list: async <T,>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
    _m: m,
  };
}

const NOW = 1_790_000_000_000;
const MIB = 1024 * 1024;
const same = (a: Uint8Array | null, b: Uint8Array) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

const idOf = (version: string) => sha256Hex(version);

console.log("what is taken as the wall panel's firmware");
{
  const good = await build();
  const got = await firmwareIn(good);
  check("a build of it: its ELF's hash and its version, read from the file", typeof got !== "string" && got.id === (await idOf("v1.2.0")) && got.version === "v1.2.0", got);
  const odd = await firmwareIn(await build({ version: "v1\u0007<b>é" }));
  check("its version: only what can be printed", typeof odd !== "string" && odd.version === "v1<b>", odd);
  const full = await firmwareIn(await build({ version: "x".repeat(32) }));
  check("…all 32 bytes of it, with no NUL after", typeof full !== "string" && full.version === "x".repeat(32), full);
  const within = new Uint8Array(good.length + 8);
  within.set(good, 8);
  check("read where it is, inside a longer buffer", typeof (await firmwareIn(within.subarray(8))) !== "string");

  const why = async (b: Uint8Array) => String(await firmwareIn(b));
  const zip = new Uint8Array(5_000);
  zip.set([0x50, 0x4b, 0x03, 0x04]);
  check("refused: a zip", /not firmware: choose jarvis_panel\.bin/.test(await why(zip)), await why(zip));
  check("refused: a bootloader, which does not say what it is", /does not say what it is/.test(await why(await build({ says: 0 }))));
  check("refused: another project's, named", /firmware for "garage_door"/.test(await why(await build({ project: "garage_door" }))));
  check("refused: another chip's", /another chip/.test(await why(await build({ chip: 9 }))));
  check("refused: cut short, by a little or to almost nothing", /cut short/.test(await why(good.subarray(0, -1))) && /cut short/.test(await why(good.subarray(0, 100))) && /cut short/.test(await why(good.subarray(0, 1))));
  const changed = good.slice();
  changed[3_000]! ^= 1;
  check("refused: one bit changed", /changed on its way/.test(await why(changed)));
  check("refused: no hash at its end", /no hash/.test(await why(await build({ hashed: 0 }))));
  check("refused: an empty file", /empty/.test(await why(new Uint8Array(0))));
}

console.log("\nkept");
{
  const st = fakeStorage();
  const store = new FirmwareStore(st);
  const names = async () => (await store.list()).map((f) => f.version + (f.latest ? "*" : "")).join(" ");
  const parts = (id: string) => [...st._m.keys()].filter((k) => k.startsWith(`firmware:part:${id}:`)).length;
  check("none to begin with", (await store.list()).length === 0);
  const a = (await store.add(await build({ version: "v1", size: 2 * MIB + 5 }), NOW)) as Firmware;
  check("one uploaded: the latest at once, with its size and when", a.latest && a.size === 2 * MIB + 5 && a.at === NOW && (await names()) === "v1*", await store.list());
  check("a refused one keeps nothing, and says why", /empty/.test(String(await store.add(new Uint8Array(0), NOW))) && (await names()) === "v1*");
  await store.add(await build({ version: "v2" }), NOW + 1);
  check("the next: it is the latest now, newest first", (await names()) === "v2* v1", await names());
  const back = await store.use(a.id);
  check("going back to the one before", back?.version === "v1" && back.latest && (await names()) === "v2 v1*", await names());
  const again = (await store.add(await build({ version: "v2" }), NOW + 2)) as Firmware;
  check("the same build again: kept once, when it first came, and the latest", (await names()) === "v2* v1" && again.at === NOW + 1 && again.latest, await names());
  await store.add(await build({ version: "v3" }), NOW + 3);
  check("pieces of a MiB, as text", parts(a.id) === 3 && [...st._m].every(([k, v]) => !k.startsWith("firmware:part:") || typeof v === "string"));
  await store.add(await build({ version: "v4" }), NOW + 4);
  check("a fourth: the oldest goes, with its pieces", (await names()) === "v4* v3 v2" && parts(a.id) === 0 && parts(await idOf("v2")) === 1, await names());
  check("one not kept: neither chosen nor removed, and the latest stays", (await store.use(a.id)) === null && !(await store.remove(a.id)) && (await names()) === "v4* v3 v2");
  check("the latest removed: none is, and its pieces go", (await store.remove(await idOf("v4"))) && (await names()) === "v3 v2" && parts(await idOf("v4")) === 0, await names());
  check("…until one is chosen", (await store.use(await idOf("v2"))) !== null && (await names()) === "v3 v2*");
}

console.log("\nthe file as a panel downloads it, and as a move carries it");
{
  const st = fakeStorage();
  const store = new FirmwareStore(st);
  const file = await build({ version: "v5", size: 2 * MIB + 12_345 });
  const { id } = (await store.add(file, NOW)) as Firmware;
  /** The whole of it, asked for as a panel does: from as far as it has come. */
  const whole = async (s: FirmwareStore): Promise<Uint8Array> => {
    const out = new Uint8Array(file.length);
    for (let at = 0; at < file.length; ) {
      const piece = await s.bytes(id, at);
      if (!piece?.length) break;
      out.set(piece, at);
      at += piece.length;
    }
    return out;
  };
  check("its pieces, joined, are the file", same(await whole(store), file));
  check("at most 1 MiB at once", (await store.bytes(id, 0))?.length === MIB);
  check("from the middle of a piece: to that piece's end", same(await store.bytes(id, MIB + 100), file.slice(MIB + 100, 2 * MIB)));
  check("…and where one ends, the next", same(await store.bytes(id, 2 * MIB), file.slice(2 * MIB)));
  check("the last byte", same(await store.bytes(id, file.length - 1), file.slice(-1)));
  check("nothing past its end, before its start, or between two bytes", (await Promise.all([file.length, file.length + MIB, -1, 0.5, NaN, Infinity].map((n) => store.bytes(id, n)))).every((x) => x === null));
  check("nor of one not kept", (await store.bytes("0".repeat(64), 0)) === null && (await store.bytes("", 0)) === null);

  // Another Jarvis, its storage filled as a move fills it: each page JSON on the way.
  const there = new Map<string, unknown>();
  const moving = (m: Map<string, unknown>) => ({
    get: async (keys: string[]) => new Map(keys.map((k) => [k, m.get(k)])),
    list: async ({ startAfter, limit }: { startAfter?: string; limit?: number }) =>
      new Map([...m].sort(([x], [y]) => (x < y ? -1 : 1)).filter(([k]) => startAfter === undefined || k > startAfter).slice(0, limit ?? Infinity)),
    put: async (entries: Record<string, unknown>) => void Object.entries(entries).forEach(([k, v]) => m.set(k, v)),
    deleteAll: async () => m.clear(),
  });
  const old = new Move(moving(st._m));
  for (let after: string | undefined; ; ) {
    const page = await old.page(after);
    await new Move(moving(there)).put(JSON.parse(JSON.stringify(page.entries)) as [string, unknown][]);
    if (page.next === null) break;
    after = page.next;
  }
  check("a move carries every entry, unchanged", there.size === st._m.size && there.size === 4 && [...st._m].every(([k, v]) => JSON.stringify(there.get(k)) === JSON.stringify(v)), [...there.keys()]);
  const moved = new FirmwareStore({ ...fakeStorage(), get: async <T,>(k: string) => there.get(k) as T | undefined });
  check("…and the file is read back there byte for byte", same(await whole(moved), file));
}

console.log("\nthe routes");
{
  const store = new FirmwareStore(fakeStorage());
  const state = {
    firmwareList: () => store.list(),
    firmwareAdd: (b: Uint8Array, now: number) => store.add(b, now),
    firmwareUse: (id: string) => store.use(id),
    firmwareRemove: (id: string) => store.remove(id),
    firmwareBytes: (id: string, from: number) => store.bytes(id, from),
  };
  const env = { STATE: { idFromName: () => "j", get: () => state } } as never;
  const bare = {} as never;
  type Body = { firmware?: Firmware | Firmware[] | null; error?: string; ok?: boolean };
  const told = async (r: Response) => ({ status: r.status, body: (await r.json()) as Body });
  const admin = async (method: string, query = "", body?: BodyInit, e = env) => told(await handleFirmware(new Request(`https://jarvis.example.com/api/firmware${query}`, { method, ...(body === undefined ? {} : { body }) }), e));
  // As a panel asks: a device whose token reaches nothing.
  const panel = (path: string, method = "GET", e = env) =>
    handleV1(new Request(`https://jarvis.example.com${path}`, { method }), e, { waitUntil() {} } as never, { kind: "device", id: "d_panel", name: "Hall panel", scopes: [] });

  const none = await panel("/api/v1/firmware");
  check("none uploaded: the panel is told null, not cached", none.headers.get("cache-control") === "no-store" && JSON.stringify(await told(none)) === JSON.stringify({ status: 200, body: { firmware: null } }));
  check("…and Settings an empty list", JSON.stringify((await admin("GET")).body) === JSON.stringify({ firmware: [] }));

  const file = await build({ version: "v6", size: MIB + 999 });
  const id = await idOf("v6");
  const up = await admin("POST", "", file);
  check("uploaded: 201, the latest", up.status === 201 && JSON.stringify((await admin("GET")).body.firmware) === JSON.stringify([up.body.firmware]) && (up.body.firmware as Firmware).latest, up);
  check("the panel is told which, with its size and no more", JSON.stringify((await told(await panel("/api/v1/firmware"))).body) === JSON.stringify({ firmware: { id, version: "v6", size: file.length } }));

  const first = await panel(`/api/v1/firmware/image?id=${id}&from=0`);
  const rest = await panel(`/api/v1/firmware/image?id=${id}&from=${MIB}`);
  check("its bytes: a file to save, its length exact, not cached",
    first.status === 200 && first.headers.get("content-type") === "application/octet-stream" && first.headers.get("content-length") === String(MIB) && first.headers.get("cache-control") === "no-store" && rest.headers.get("content-length") === "999");
  check("…and they are the file", same(new Uint8Array([...new Uint8Array(await first.arrayBuffer()), ...new Uint8Array(await rest.arrayBuffer())]), file));
  const wrong = [`id=${id}&from=${file.length}`, `id=${id}&from=-1`, `id=${id}&from=1.5`, `id=${id}&from=`, `id=${id}`, `id=${id}&from=0x10`, `id=${id}&from=${"9".repeat(400)}`, `id=${"0".repeat(64)}&from=0`, "from=0"];
  const said = await Promise.all(wrong.map(async (q) => told(await panel(`/api/v1/firmware/image?${q}`))));
  check("any other place, or id: 404, in JSON", said.every((r) => r.status === 404 && typeof r.body.error === "string"), said.map((r) => r.status));
  check("a panel only reads", (await panel("/api/v1/firmware", "POST")).status === 405 && (await panel(`/api/v1/firmware/image?id=${id}&from=0`, "DELETE")).status === 405);
  check("a path beside them is nobody's", (await panel("/api/v1/firmware/images")).status === 404 && (await panel("/api/v1/firmware/")).status === 404);

  const bad = await admin("POST", "", "PK\u0003\u0004 not firmware");
  check("a wrong file: 400, why in words, and the latest stays", bad.status === 400 && /not firmware/.test(bad.body.error ?? "") && (await store.list()).length === 1, bad);
  check("over 6 MB: 413", (await admin("POST", "", new Uint8Array(MAX_FIRMWARE + 1))).status === 413);
  check("…and 6 MB itself is taken", (await admin("POST", "", await build({ version: "v7", size: MAX_FIRMWARE }))).status === 201 && (await store.bytes(await idOf("v7"), MAX_FIRMWARE - 1))?.length === 1);
  const back = await admin("PATCH", "", JSON.stringify({ id }));
  check("a kept one made the latest", back.status === 200 && (back.body.firmware as Firmware).version === "v6" && (await store.list()).map((f) => f.latest).join() === "false,true", back);
  check("one not kept, or none named: 404", (await Promise.all([admin("PATCH", "", JSON.stringify({ id: "x" })), admin("PATCH", "", "[]"), admin("DELETE", "?id=x"), admin("DELETE")])).every((r) => r.status === 404));
  check("removed", (await admin("DELETE", `?id=${id}`)).status === 200 && (await store.list()).map((f) => f.version).join() === "v7");
  check("…and the panel has none to fetch, as the latest is gone", (await told(await panel("/api/v1/firmware"))).body.firmware === null && (await panel(`/api/v1/firmware/image?id=${id}&from=0`)).status === 404);
  check("any other method: 405", (await admin("PUT", "", "{}")).status === 405);
  check("no Durable Object: 503", (await admin("GET", "", undefined, bare)).status === 503 && (await panel("/api/v1/firmware", "GET", bare)).status === 503 && (await panel("/api/v1/firmware/image?id=x&from=0", "GET", bare)).status === 503);
}

console.log("\nwho may");
{
  check("uploading and choosing: an admin's, whatever a device holds", ["GET", "POST", "PATCH", "DELETE"].every((m) => requiredScope("/api/firmware", m) === "owner"));
  check("reading it: anything signed in", requiredScope("/api/v1/firmware", "GET") === "any" && requiredScope("/api/v1/firmware/image", "GET") === "any");
  check("nothing beside those", ["/api/v1/firmware/", "/api/v1/firmwares", "/api/v1/firmware/images", "/api/firmware/x"].every((p) => requiredScope(p, "GET") === "owner"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
