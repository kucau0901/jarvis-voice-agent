import type { Env } from "../types.ts";
import { isAdmin, personOf, type Principal } from "../lib/auth.ts";
import { OWNER } from "../lib/context.ts";
import { json, readObject } from "../lib/http.ts";
import { stateStub } from "../lib/state-client.ts";
import { facebookRouting, ROUTING_UNVERIFIED } from "../lib/facebook-targets.ts";
import { browserDeps, reportResponse } from "./facebook-targets.ts";

/**
 * The no-send routing preview: the comment-row structure diagnostic
 * (lib/facebook-targets.ts) against the owner's handled ledger
 * (routes/handled.ts), asked for by the owner, by hand.
 *
 *   POST /api/facebook/routing   {"diagnose": "routing"}, and nothing else in the body or the address
 *
 *   200  {read: true, candidates, structured, handled, unhandled, unsupported, …}
 *   409 / 503  as /api/facebook/targets; 404 when no browser is set up; 503 without the STATE object
 *   500  a stored ledger that is not one (lib/handled.ts readLedger): the browser is not asked
 *
 * A structured row is skipped as handled when its comment's number equals,
 * exactly, one the owner marked. Only the two counts come back: never a
 * comment's number, from the page or the ledger. Every answer says
 * timestamps, ownPost and freshness are "unverified" and eligibleForPosting
 * is 0: `unhandled` is a count, not a list of targets.
 *
 * The owner's alone, checked here first (the gate lets every admin through).
 * No tool, routine or job reaches it. It reads the ledger once and the front
 * tab once; it writes nothing, opens no tab, navigates nowhere, sends no input,
 * signs nobody in and asks no model.
 */

const MAX_BODY = 1024;
const NO_STORE = { headers: { "cache-control": "no-store" } };

const refuse = (status: number, error: string): Response => json({ error, read: false, ...ROUTING_UNVERIFIED }, { status, ...NO_STORE });

export async function handleFacebookRouting(req: Request, env: Env, principal: Principal): Promise<Response> {
  if (principal.kind === "device" || !isAdmin(principal) || personOf(principal) !== OWNER) {
    return refuse(403, "the Facebook routing preview is the owner's alone");
  }
  if (req.method !== "POST") return refuse(405, "POST only");
  if ([...new URL(req.url).searchParams.keys()].length) return refuse(400, "nothing goes in the address: nothing was read");
  const b = await readObject(req, MAX_BODY);
  if (!b || Object.keys(b).length !== 1 || b.diagnose !== "routing") {
    return refuse(400, 'send exactly {"diagnose": "routing"}: nothing was read');
  }
  if (!env.BROWSER_URL) return refuse(404, "no browser is set up: Settings → Browser");
  const state = stateStub(env);
  if (!state) return refuse(503, "the routing preview needs the STATE Durable Object");

  // Before the browser: a ledger that is not one throws here, and the page is never asked.
  const handled = new Set((await state.handledList(OWNER)).map((e) => e.id));
  return reportResponse(await facebookRouting(browserDeps(env.BROWSER_URL), handled));
}
