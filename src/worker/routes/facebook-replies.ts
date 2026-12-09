import type { Env } from "../types.ts";
import { isAdmin, personOf, type Principal } from "../lib/auth.ts";
import { OWNER } from "../lib/context.ts";
import { json, readObject } from "../lib/http.ts";
import { stateStub } from "../lib/state-client.ts";

/**
 * The owner's Facebook replies (lib/facebook-replies-runtime.ts, run by the object's alarm, state.ts).
 *
 *   GET  /api/facebook/replies                                         status: saved scope, schedule, enabled
 *        state, baseline, first and last runs, open claims, what is missing, and how to stop it
 *   POST /api/facebook/replies  {"action": "preflight"}                no-send: one read-only probe and listing
 *   POST /api/facebook/replies  {"action": "profile-card", "pageId": "…", "postId": "…"}
 *        no-send, needing no saved config: one read-only reading of the front tab about that one post
 *        (lib/facebook-profile-card.ts profileCardDiagnostic). The page ID and post key are lookups only, never
 *        who anyone is and never a permission. 200 with the diagnostic, read or refused; 400 with it when the
 *        page ID or post key is malformed. It enables, writes, claims and drafts nothing.
 *   POST /api/facebook/replies  {"action": "observe", "postId": "…"}
 *        no-send, needing no saved config: arms one observation of the post the front tab is on, run once by the
 *        alarm (lib/facebook-observe.ts); its result is in the status under `observe`. 200 armed; 400 a malformed post
 *        key; 409 with a fixed word when the front tab could not be read as that post's thread. It enables, claims,
 *        drafts and sends nothing.
 *   POST /api/facebook/replies  {"action": "observe-cancel"}           the observation off, always; no wake after
 *   POST /api/facebook/replies  {"action": "disable"}                  off, always; no wake after
 *   POST /api/facebook/replies  {"action": "enable", "pageId": "…", "postIds": ["…"]}
 *        409 and nothing written unless every real contract is there and proves itself in this request
 *
 * Exactly these bodies, and nothing in the address. The owner's alone, checked here first, as the other Facebook
 * routes are (the gate lets every admin through), and again by the object. No tool, routine or job reaches it.
 * Nothing here reads the browser or asks a model itself; the preflight and enable read through the object.
 */

const MAX_BODY = 8192;
const NO_STORE = { headers: { "cache-control": "no-store" } };

const refuse = (status: number, error: string): Response => json({ error }, { status, ...NO_STORE });

export async function handleFacebookReplies(req: Request, env: Env, principal: Principal): Promise<Response> {
  if (principal.kind === "device" || !isAdmin(principal) || personOf(principal) !== OWNER) {
    return refuse(403, "Facebook replies are the owner's alone");
  }
  if ([...new URL(req.url).searchParams.keys()].length) return refuse(400, "nothing goes in the address");
  if (req.method !== "GET" && req.method !== "POST") return refuse(405, "GET or POST only");
  const state = stateStub(env);
  if (!state) return refuse(503, "Facebook replies need the STATE Durable Object");

  if (req.method === "GET") {
    const s = await state.facebookRepliesStatus(OWNER);
    return s ? json(s, NO_STORE) : refuse(403, "Facebook replies are the owner's alone");
  }

  const b = await readObject(req, MAX_BODY);
  const keys = b ? Object.keys(b).sort().join(",") : "";
  if (b && keys === "action" && b.action === "preflight") {
    const r = await state.facebookRepliesPreflight(OWNER);
    return r ? json(r, NO_STORE) : refuse(403, "Facebook replies are the owner's alone");
  }
  if (b && keys === "action,pageId,postId" && b.action === "profile-card") {
    const r = await state.facebookRepliesProfileCard(OWNER, { pageId: b.pageId, postId: b.postId });
    if (!r) return refuse(403, "Facebook replies are the owner's alone");
    const status = r.reason === "bad-page-id" || r.reason === "bad-post-id" ? 400 : 200;
    return json(r, { status, ...NO_STORE });
  }
  if (b && keys === "action" && b.action === "disable") {
    const r = await state.facebookRepliesDisable(OWNER);
    return r ? json(r, NO_STORE) : refuse(403, "Facebook replies are the owner's alone");
  }
  if (b && keys === "action,postId" && b.action === "observe") {
    const r = await state.facebookObserveArm(OWNER, { postId: b.postId });
    if (!r) return refuse(403, "Facebook replies are the owner's alone");
    const status = r.ok === true ? 200 : r.status === 400 ? 400 : 409;
    return json(r, { status, ...NO_STORE });
  }
  if (b && keys === "action" && b.action === "observe-cancel") {
    const r = await state.facebookObserveCancel(OWNER);
    return r ? json(r, NO_STORE) : refuse(403, "Facebook replies are the owner's alone");
  }
  if (b && keys === "action,pageId,postIds" && b.action === "enable") {
    const r = await state.facebookRepliesEnable(OWNER, { pageId: b.pageId, postIds: b.postIds });
    if (!r) return refuse(403, "Facebook replies are the owner's alone");
    const status = r.ok === true ? 200 : r.status === 400 ? 400 : 409;
    return json(r, { status, ...NO_STORE });
  }
  return refuse(
    400,
    'send exactly {"action": "preflight"}, {"action": "profile-card", "pageId": "…", "postId": "…"}, {"action": "observe", "postId": "…"}, {"action": "observe-cancel"}, {"action": "disable"} or {"action": "enable", "pageId": "…", "postIds": ["…"]}',
  );
}
