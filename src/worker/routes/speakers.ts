import type { Env } from "../types.ts";
import { err, json, readObject, redact } from "../lib/http.ts";
import { haConfig } from "../lib/ha.ts";
import { homeUrl, isPlayer, playOn, speakers, stopOn } from "../lib/speakers.ts";

/**
 * The house's speakers, for a wall panel to have Jarvis's voice come out of one
 * (lib/speakers.ts; docs/api.md, "Speakers"). Both need the `home` scope:
 *
 *   GET  /api/v1/speakers   {speakers: [{id, name, available}]}
 *   POST /api/v1/speakers   {id, action: "play", url, live?} or {id, action: "stop"} → {ok: true}
 */

const MAX_BODY = 4 * 1024;

export async function handleSpeakers(req: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname !== "/api/v1/speakers") return null;
  if (req.method !== "GET" && req.method !== "POST") return err(405, "GET or POST only");
  const cfg = haConfig(env);
  // Not 404, which is what a Jarvis from before this answers.
  if (!cfg) return err(503, "Home Assistant is not set up here");
  try {
    if (req.method === "GET") {
      return json({ speakers: (await speakers(cfg)).map(({ id, name, available }) => ({ id, name, available })) });
    }
    const b = await readObject(req, MAX_BODY);
    if (!b || !isPlayer(b.id) || (b.action !== "play" && b.action !== "stop")) return err(400, 'send {id, action: "play" or "stop", url}');
    if (b.action === "stop") {
      await stopOn(cfg, b.id);
      return json({ ok: true });
    }
    const sound = homeUrl(b.url);
    if (!sound) return err(400, "url must be http:// at a private address, as the speaker can reach it at home");
    const speaker = (await speakers(cfg)).find((s) => s.id === b.id);
    if (!speaker) return err(400, "no speaker here by that id");
    // Home Assistant would accept it and play nothing.
    if (!speaker.available) return err(409, `${speaker.name} is not available`);
    await playOn(cfg, speaker, sound, b.live === true);
    return json({ ok: true });
  } catch (e) {
    return err(502, redact(e instanceof Error ? e.message : String(e)));
  }
}
