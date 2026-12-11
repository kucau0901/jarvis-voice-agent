import { callService, renderTemplate, type HaConfig } from "./ha.ts";
import { tidy } from "./quote.ts";

/**
 * The house's speakers (Home Assistant's media players), for a wall panel whose
 * own is too quiet to play Jarvis's voice on one of them. The panel holds the
 * sound and serves it at home; Jarvis only asks Home Assistant to have the
 * speaker fetch it there, so no Home Assistant token is ever on a panel.
 *
 * Kept free of Worker globals beyond fetch, so Node can test it.
 */

export interface Speaker {
  id: string;
  name: string;
  available: boolean;
  /** Google's: told the sound's type as it is, and that a stream has no end. */
  cast: boolean;
  /** It can say something over what is playing, then go on with it. */
  announces: boolean;
}

/** Home Assistant's MediaPlayerEntityFeature: playing what it is sent, and announcing. */
const PLAY_MEDIA = 512;
const ANNOUNCE = 1_048_576;

const TEMPLATE =
  "{%- set cast = integration_entities('cast') -%}{%- set ns = namespace(out=[]) -%}" +
  "{%- for s in states.media_player -%}" +
  "{%- set ns.out = ns.out + [{'i': s.entity_id, 'n': s.name, 's': s.state, 'f': s.attributes.supported_features | int(0), 'c': s.entity_id in cast}] -%}" +
  "{%- endfor -%}{{ ns.out | tojson }}";

const PLAYER = /^media_player\.[a-z0-9_]+$/;

/** Whether this is a media player's id. */
export const isPlayer = (id: unknown): id is string => typeof id === "string" && PLAYER.test(id);

/** The speakers a sound can be sent to, by name. Throws if the house cannot be asked. */
export async function speakers(cfg: HaConfig, fetchImpl: typeof fetch = fetch): Promise<Speaker[]> {
  const rows = JSON.parse(await renderTemplate(cfg, TEMPLATE, fetchImpl)) as { i: string; n: unknown; s: string; f: number; c: boolean }[];
  return rows
    .filter((r) => isPlayer(r.i) && (r.f & PLAY_MEDIA) !== 0)
    .map((r) => ({ id: r.i, name: tidy(String(r.n)) || r.i, available: r.s !== "unavailable", cast: r.c, announces: (r.f & ANNOUNCE) !== 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Where a sound is, if it is in the home: plain http at a private IPv4 address,
 * as it will be fetched. Null for anything else: a speaker is never sent out to
 * the internet, or to a name that could be anywhere.
 */
export function homeUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300 || !URL.canParse(v)) return null;
  const u = new URL(v);
  const home = /^(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/;
  return u.protocol === "http:" && !u.username && !u.password && home.test(u.hostname) ? u.href : null;
}

/** Have a speaker fetch and play a sound: one clip, or (`live`) one that goes on until it is stopped. Throws if refused. */
export async function playOn(cfg: HaConfig, speaker: Speaker, url: string, live: boolean, fetchImpl: typeof fetch = fetch): Promise<void> {
  await callService(
    cfg,
    "media_player",
    "play_media",
    speaker.id,
    {
      media_content_id: url,
      // Cast wants the type of the file; the rest know "music".
      media_content_type: speaker.cast ? "audio/wav" : "music",
      ...(speaker.announces && !live ? { announce: true } : {}),
      ...(speaker.cast && live ? { extra: { stream_type: "LIVE" } } : {}),
    },
    fetchImpl,
  );
}

/** Stop what a speaker is playing. Throws if refused. */
export async function stopOn(cfg: HaConfig, id: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await callService(cfg, "media_player", "media_stop", id, {}, fetchImpl);
}
