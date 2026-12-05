/**
 * A question out of hops whose rest may go to a background job (lib/router.ts handOff): the last hop's reply, read
 * back (lib/router-prompt.ts handOffSteps), what is said once a job has been accepted, and the one logical asking a
 * job may be started for (HandOffKey). Pure, so Node tests it (test/job-handoff.test.ts).
 */

/** Said after the answer, and only once a job has been accepted: true then, and promising nothing about how it ends. */
export const HANDED_OFF = "I've started a background job to look further; it's in Jobs.";

/**
 * Said instead, when the same asking (the same HandOffKey) reached Jarvis again and its job already exists: true, and
 * never that a new one was started.
 */
export const HANDED_OFF_ALREADY = "A background job for this was already started; it's in Jobs.";

/** A handed-off job's title when what they asked leaves nothing to name it by: never derived from the brief. */
export const HANDOFF_TITLE = "Looking further into your question";

/**
 * One logical asking, as the browser named it: live voice by browser connection and GPT-Live delegation id, typed chat
 * by the id the app made for that one submission (src/app/chat.ts), on the screen it came from (lib/shared.ts
 * originOf, its id only). Never the words: the same words asked again are a new asking. The screen id is a namespace,
 * not who may ask: that is the route's (routes/delegate.ts) and the person's (Jobs.handOff).
 */
export type HandOffKey = { origin: string; id: string } & (
  { surface: "live"; connection: string } | { surface: "chat"; connection?: undefined }
);

/** A screen's id, as originOf takes it. */
const ORIGIN_ID = /^[A-Za-z0-9_-]{6,64}$/;
/** GPT-Live's delegation id: opaque, so any plausible token, not assumed to be a UUID. */
const LIVE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const CONNECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Typed chat's own, one per submission: `chat_` and a random UUID. The old fixed "typed" is not one. */
const CHAT_ID = /^chat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `k` is a key as handOffKeyOf makes them: checked again wherever one is used. */
export function validHandOffKey(k: unknown): k is HandOffKey {
  const v = k as Partial<HandOffKey> | null;
  if (!v || typeof v !== "object" || typeof v.origin !== "string" || !ORIGIN_ID.test(v.origin) || typeof v.id !== "string") return false;
  if (v.surface === "live") return LIVE_ID.test(v.id) && v.id !== "typed" && typeof v.connection === "string" && CONNECTION_ID.test(v.connection);
  if (v.surface === "chat") return CHAT_ID.test(v.id) && v.connection === undefined;
  return false;
}

/** A live request without the browser's connection UUID is legacy: answer it, but do not create a job from an ambiguous id. */
export function handOffKeyOf(surface: unknown, origin: { id: string } | null, id: unknown, connection?: unknown): HandOffKey | null {
  if (!origin || typeof id !== "string") return null;
  const k = { surface: surface === undefined ? "live" : surface === "chat" ? "chat" : null, origin: origin.id, id, connection };
  return validHandOffKey(k) ? k : null;
}

const B32 = "0123456789abcdefghjkmnpqrstvwxyz";

/**
 * The id of the one job a key may start for `person` (lib/context.ts personOfWho): "jh" and 130 bits of the SHA-256 of
 * the JSON of the scoped key, lower-case letters and digits as every job id (mac-build.ts JOB). No raw ids in it.
 */
export async function handOffJobId(person: string, k: HandOffKey): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(["handoff/1", person, k.surface, k.origin, k.connection ?? null, k.id]));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  let bits = 0;
  let acc = 0;
  let s = "jh";
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && s.length < 28) {
      bits -= 5;
      s += B32[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
    if (s.length >= 28) break;
  }
  return s;
}

/** A BRIEF label at the start of a line, however it is dressed (bold, a heading, a list mark). */
const LINE_BRIEF = /^[ \t>#*_-]*brief[ \t*_]*:/im;
/** Or anywhere, in capitals: the label put on the answer's own line. */
const ANY_BRIEF = /\bBRIEF\b[ \t*_]*:/;
/**
 * Or on the answer's own line in any case, where it reads as a label rather than words: starting a sentence
 * ("Two. Brief: …") or marked up ("**Brief:**"). "in brief:" inside a sentence is neither.
 */
const INLINE_BRIEF = /(?<=[.!?]["')\]]*[ \t]+)[*_]*brief[ \t*_]*:|(?<!\w)[*_]+[ \t]*brief[ \t*_]*:/i;
const ANSWER_LABEL = /^[ \t>#*_-]*answer[ \t*_]*:[ \t*_]*/i;
const NO_BRIEF = /^(none|nothing|n\/?a|-+)\.?$/i;

/**
 * The last hop's reply: what is said, and the brief for a job only when the reply is in the shape asked for, an
 * answer and then a line starting BRIEF:. Without a label it is said as it is. Whatever follows a BRIEF label is
 * never said, in the shape or not: a brief is for the job, not for the person.
 */
export function handOffOf(text: string): { say: string; brief: string | null } {
  const line = LINE_BRIEF.exec(text);
  const any = ANY_BRIEF.exec(text);
  const inline = INLINE_BRIEF.exec(text);
  const cut = Math.min(line?.index ?? Infinity, any?.index ?? Infinity, inline?.index ?? Infinity);
  const say = (cut === Infinity ? text : text.slice(0, cut)).replace(ANSWER_LABEL, "").replace(/[\s*_#>-]+$/, "").trim();
  if (cut === Infinity) return { say, brief: null };
  const rest = text.slice(cut).replace(/^[ \t>#*_-]*brief[ \t*_]*:[ \t*_]*/i, "").trim();
  const shaped = line?.index === cut && !!say && !!rest && !NO_BRIEF.test(rest) && !LINE_BRIEF.test(rest) && !ANY_BRIEF.test(rest) && !INLINE_BRIEF.test(rest) &&!/^[ \t>#*_-]*answer[ \t*_]*:/im.test(rest);
  return { say, brief: shaped ? rest : null };
}
