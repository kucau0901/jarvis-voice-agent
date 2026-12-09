import type { Env } from "../types.ts";
import { isAdmin, personOf, type Principal } from "../lib/auth.ts";
import { OWNER } from "../lib/context.ts";
import { json, readObject } from "../lib/http.ts";
import { dialWebSocket, type BrowserDeps } from "../lib/browser.ts";
import { facebookTargets, UNVERIFIED } from "../lib/facebook-targets.ts";

/**
 * The comment-row structure diagnostic (lib/facebook-targets.ts), asked for by
 * the owner, by hand.
 *
 *   POST /api/facebook/targets   {"diagnose": "structure"}, and nothing else in the body or the address
 *
 *   200  {read: true, candidates, structured, unsupported: {reason: count}, …}
 *   409  {read: false, side, unsupported: reason, …}: the page in front is not one to read (not on
 *        https://www.facebook.com, loading, asking who you are, moved while being read, …)
 *   503  the same, when the browser itself did not answer; 404 when none is set up
 *
 * `side` says who gave the reason: "browser" is this code's own word for what
 * the browser did, "page" what the page answered. Only the browser's side
 * makes a 503: a page cannot answer its way to one.
 *
 * Every answer, a refusal here included, also says timestamps and ownPost are
 * "unverified" and eligibleForPosting is 0: this declares nothing fit to reply
 * to. It gives counts and reasons only, never a link, a comment's number or
 * words, an author, or the page's address.
 *
 * The owner's alone, checked here before anything else, as the handled ledger
 * is (routes/handled.ts): the owner key, or the first person signed in. Never
 * another admin, a member or a device, whatever they are granted. There is no
 * tool for it and no routine or job reaches it: it runs only when this is
 * posted, with that body, so not by a link followed or a page reloaded.
 *
 * It reads the tab already in front, once. It opens no tab, navigates nowhere,
 * sends no input, signs nobody in, asks no model and stores nothing.
 */

const MAX_BODY = 1024;
const NO_STORE = { headers: { "cache-control": "no-store" } };

/** Refused here, before the browser was asked anything. */
const refuse = (status: number, error: string): Response => json({ error, read: false, ...UNVERIFIED }, { status, ...NO_STORE });

export async function handleFacebookTargets(req: Request, env: Env, principal: Principal): Promise<Response> {
  if (principal.kind === "device" || !isAdmin(principal) || personOf(principal) !== OWNER) {
    return refuse(403, "the Facebook structure diagnostic is the owner's alone");
  }
  if (req.method !== "POST") return refuse(405, "POST only");
  if ([...new URL(req.url).searchParams.keys()].length) return refuse(400, "nothing goes in the address: nothing was read");
  const b = await readObject(req, MAX_BODY);
  if (!b || Object.keys(b).length !== 1 || b.diagnose !== "structure") {
    return refuse(400, 'send exactly {"diagnose": "structure"}: nothing was read');
  }
  if (!env.BROWSER_URL) return refuse(404, "no browser is set up: Settings → Browser");

  return reportResponse(await facebookTargets(browserDeps(env.BROWSER_URL)));
}

/**
 * The browser at `base`, asked within `within` ms (20 seconds unless said), counted from this call: make one per
 * use. Shared with routes/facebook-routing.ts and the Facebook replies wiring (state.ts).
 */
export function browserDeps(base: string, within = 20_000): BrowserDeps {
  return {
    base,
    fetch: (url, init) => fetch(url, init),
    dial: dialWebSocket,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    signal: AbortSignal.timeout(within),
  };
}

/** 200 when read; 503 when the browser itself did not answer; 409 otherwise. Shared with routes/facebook-routing.ts. */
export function reportResponse(report: { read: true } | { read: false; side: "browser" | "page"; unsupported: string }): Response {
  if (report.read) return json(report, NO_STORE);
  const status = report.side === "browser" && (report.unsupported === "browser-unreachable" || report.unsupported === "no-answer") ? 503 : 409;
  return json({ error: `not read: ${report.unsupported}`, ...report }, { status, ...NO_STORE });
}
