// The house's speakers (src/worker/lib/speakers.ts, routes/speakers.ts): which
// are offered to a wall panel, what Home Assistant is asked to play on one, and
// that a speaker is only ever sent somewhere in the home. Home Assistant is
// made up here, and so is everything in it.
import { homeUrl } from "../src/worker/lib/speakers.ts";
import { handleV1 } from "../src/worker/routes/v1.ts";
import { requiredScope } from "../src/worker/lib/scopes.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, got?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`, got !== undefined ? JSON.stringify(got).slice(0, 400) : "");
  }
}

const PLAY_MEDIA = 512;
const ANNOUNCE = 1_048_576;
const PAUSE = 1;

/** As the template in lib/speakers.ts has Home Assistant give them. */
const HOUSE = [
  { i: "media_player.study", n: "Study", s: "idle", f: PLAY_MEDIA | PAUSE, c: true },
  { i: "media_player.hall", n: "Hall\n  speaker", s: "off", f: PLAY_MEDIA | ANNOUNCE, c: false },
  { i: "media_player.attic", n: "Attic", s: "unavailable", f: PLAY_MEDIA, c: true },
  { i: "media_player.old_radio", n: "Old radio", s: "on", f: PAUSE, c: false },
  { i: "light.desk", n: "Desk", s: "on", f: PLAY_MEDIA, c: false },
];

const env = { HA_BASE_URL: "https://ha.example.com/", HA_TOKEN: "made-up-token" };
const SOUND = "http://192.168.1.20:8081/4be1.wav";

/** What Home Assistant was asked, and what it answers. */
let asked: { path: string; auth: string | null; body: Record<string, unknown> }[] = [];
let answer = (path: string): Response => (path === "/api/template" ? new Response(JSON.stringify(HOUSE)) : new Response("[]"));
const asHouse = answer;

const real = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(url)).pathname;
  asked.push({ path, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
  return answer(path);
}) as typeof fetch;

async function panel(method: string, body?: unknown, e: object = env): Promise<{ status: number; body: Record<string, unknown> }> {
  asked = [];
  const req = new Request("https://jarvis.example.com/api/v1/speakers", { method, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  const res = await handleV1(req, e as never, { waitUntil() {} } as never, { kind: "device", id: "d_panel", name: "Hall panel", scopes: ["home"] });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const services = () => asked.filter((a) => a.path.startsWith("/api/services/"));

try {
  console.log("which speakers there are");
  {
    const r = await panel("GET");
    check(
      "each that can be sent something to play, by name, and nothing more said of it",
      JSON.stringify(r.body) ===
        JSON.stringify({
          speakers: [
            { id: "media_player.attic", name: "Attic", available: false },
            { id: "media_player.hall", name: "Hall speaker", available: true },
            { id: "media_player.study", name: "Study", available: true },
          ],
        }),
      r,
    );
    check("in one request, as the house's own", asked.length === 1 && asked[0]!.path === "/api/template" && asked[0]!.auth === "Bearer made-up-token", asked);
    check("which asks which are Google's", String(asked[0]!.body.template).includes("integration_entities('cast')"));
  }

  console.log("\nplaying on one");
  {
    const cast = await panel("POST", { id: "media_player.study", action: "play", url: SOUND });
    check(
      "a Google speaker: the sound's own type",
      cast.status === 200 && JSON.stringify(services()) === JSON.stringify([{ path: "/api/services/media_player/play_media", auth: "Bearer made-up-token", body: { media_content_id: SOUND, media_content_type: "audio/wav", entity_id: "media_player.study" } }]),
      services(),
    );
    await panel("POST", { id: "media_player.study", action: "play", url: SOUND, live: true });
    check("…one with no end: as live", JSON.stringify(services()[0]?.body) === JSON.stringify({ media_content_id: SOUND, media_content_type: "audio/wav", extra: { stream_type: "LIVE" }, entity_id: "media_player.study" }), services());
    await panel("POST", { id: "media_player.hall", action: "play", url: SOUND });
    check("another kind: as music, said over what is playing where it can be", JSON.stringify(services()[0]?.body) === JSON.stringify({ media_content_id: SOUND, media_content_type: "music", announce: true, entity_id: "media_player.hall" }), services());
    await panel("POST", { id: "media_player.hall", action: "play", url: SOUND, live: true });
    check("…one with no end: not over it, or it never goes on", JSON.stringify(services()[0]?.body) === JSON.stringify({ media_content_id: SOUND, media_content_type: "music", entity_id: "media_player.hall" }), services());
    await panel("POST", { id: "media_player.hall", action: "play", url: SOUND, live: "yes" });
    check("live is true, or it is not", services()[0]?.body.announce === true, services());
  }

  console.log("\nstopping it");
  {
    const r = await panel("POST", { id: "media_player.study", action: "stop" });
    check("stopped, with nothing else asked first", r.status === 200 && asked.length === 1 && asked[0]!.path === "/api/services/media_player/media_stop" && JSON.stringify(asked[0]!.body) === JSON.stringify({ entity_id: "media_player.study" }), asked);
  }

  console.log("\nwhat is refused, with the house asked to do nothing");
  {
    const no = async (name: string, status: number, body: unknown) => {
      const r = await panel("POST", body);
      check(name, r.status === status && typeof r.body.error === "string" && services().length === 0, { r, asked });
    };
    await no("one that is not available, at once", 409, { id: "media_player.attic", action: "play", url: SOUND });
    await no("one there is not", 400, { id: "media_player.garage", action: "play", url: SOUND });
    await no("one that cannot be sent anything", 400, { id: "media_player.old_radio", action: "play", url: SOUND });
    await no("something that is not a speaker", 400, { id: "light.desk", action: "play", url: SOUND });
    await no("…nor stopped", 400, { id: "light.desk", action: "stop" });
    await no("another action", 400, { id: "media_player.study", action: "turn_off" });
    await no("no sound", 400, { id: "media_player.study", action: "play" });
    await no("a sound out on the internet", 400, { id: "media_player.study", action: "play", url: "http://radio.example.com/a.wav" });
    await no("not JSON", 400, "play");
    await no("too long", 400, { id: "media_player.study", action: "play", url: SOUND, x: "x".repeat(5_000) });
    check("another method", (await panel("DELETE")).status === 405);
  }

  console.log("\nan address in the home");
  {
    for (const ok of ["http://192.168.1.20:8081/a.wav", "http://10.0.0.7/a", "http://172.16.0.9/a", "http://172.31.255.1/a"]) check(`yes: ${ok}`, homeUrl(ok) === ok, homeUrl(ok));
    const not = ["https://192.168.1.20/a", "http://172.15.0.1/a", "http://172.32.0.1/a", "http://8.8.8.8/a", "http://127.0.0.1/a", "http://169.254.1.1/a", "http://192.168.1.20.example.com/a", "http://10.example.com/a", "http://panel.local/a", "http://[fd00::1]/a", "http://me:pw@192.168.1.20/a", "ftp://192.168.1.20/a", "192.168.1.20/a", `http://192.168.1.20/${"a".repeat(300)}`, "", null, 7];
    for (const bad of not) check(`no: ${String(bad).slice(0, 40)}`, homeUrl(bad) === null, homeUrl(bad));
    check("read as a speaker would: a number is the address it is", homeUrl("http://0x08080808/a") === null && homeUrl("http://0xC0A80114/a") === "http://192.168.1.20/a");
  }

  console.log("\nwhen the house cannot be asked");
  {
    const none = await panel("GET", undefined, {});
    check("no Home Assistant: said so, and not as a Jarvis without this would", none.status === 503 && /not set up/.test(String(none.body.error)) && asked.length === 0, none);
    answer = () => new Response("boom", { status: 500 });
    const down = await panel("GET");
    check("it fails: said so", down.status === 502 && /Home Assistant said 500/.test(String(down.body.error)), down);
    answer = (path) => (path === "/api/template" ? asHouse(path) : new Response("no such service", { status: 400 }));
    const refused = await panel("POST", { id: "media_player.study", action: "play", url: SOUND });
    check("it refuses to play: said so", refused.status === 502 && /no such service/.test(String(refused.body.error)), refused);
    answer = () => new Response("None");
    check("not a list: said, not taken as no speakers", (await panel("GET")).status === 502);
    answer = asHouse;
  }

  console.log("\nwho may");
  check("whoever may use the house", requiredScope("/api/v1/speakers", "GET") === "home" && requiredScope("/api/v1/speakers", "POST") === "home");
} finally {
  globalThis.fetch = real;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
