import type { Env } from "../types.ts";
import { isAdmin, personOf, type Principal } from "../lib/auth.ts";
import { OWNER } from "../lib/context.ts";
import { err, json, readObject } from "../lib/http.ts";
import { stateStub } from "../lib/state-client.ts";
import { HANDLED_MAX, TARGETS_MAX, commentIdOf } from "../lib/handled.ts";

/**
 * The owner's handled ledger (lib/handled.ts): Facebook comments the owner
 * marked, by hand, as dealt with.
 *
 *   GET    /api/facebook/handled            {items, count, max}: every mark, oldest first
 *   GET    /api/facebook/handled?target=    {id, handled, item}: whether one comment is marked
 *   POST   /api/facebook/handled            {target} or {targets: [...]}: marked, all or none;
 *                                           {added, already, items, count, max}, items read back from storage
 *   DELETE /api/facebook/handled?target=    one mark taken back; 404 when it was not there
 *
 * GET and DELETE take one `target` and no other parameter, a link URL-encoded:
 * anything else in the query is a 400 (queryTarget). A stored ledger that is
 * not one, or a removal still there when read back, throws in the state host
 * and is a 500 from index.ts, with nothing written: never an empty list or a 404.
 *
 * A target is a comment's numeric ID as text, or its https://…facebook.com/…
 * link with one numeric comment_id. It comes from the owner's own request:
 * there is no tool for this, so no model chooses what is marked.
 *
 * The owner's alone: the owner key, or the first person signed in. The gate
 * already keeps devices and members out (lib/scopes.ts: "owner"), but it lets
 * every family admin through, so this checks again, for itself. The ledger is
 * always the owner's own, whatever the request says.
 *
 * Every mark is "manual": the owner said so. Nothing here reads Facebook,
 * posts, or says a reply was verified.
 */

const MAX_BODY = 16 * 1024;

/**
 * The query's one target, or null when the query is empty; refused before the
 * target is looked at when the query holds anything else.
 *
 * A link pasted into ?target= without encoding loses everything after its
 * first &: those become parameters of this request, not of the link. So
 * `?target=https://…?comment_id=A&reply_comment_id=B` would arrive as a link
 * to A alone, and a reply's link would pass for its parent's. A second target,
 * or any other parameter, is therefore refused rather than dropped.
 */
function queryTarget(url: URL): { target: string | null } | { error: string } {
  const keys = [...url.searchParams.keys()];
  if (keys.length === 0) return { target: null };
  if (keys.length !== 1 || keys[0] !== "target") {
    return { error: "give one target and nothing else in the query: a link must be URL-encoded, or what follows its first & is cut off it" };
  }
  return { target: url.searchParams.get("target") };
}

export async function handleHandled(req: Request, env: Env, principal: Principal): Promise<Response> {
  if (principal.kind === "device" || !isAdmin(principal) || personOf(principal) !== OWNER) {
    return err(403, "the handled ledger is the owner's alone");
  }
  const state = stateStub(env);
  if (!state) return err(503, "the handled ledger needs the STATE Durable Object");
  const url = new URL(req.url);

  if (req.method === "GET") {
    const q = queryTarget(url);
    if ("error" in q) return err(400, q.error);
    if (q.target === null) {
      const items = await state.handledList(OWNER);
      return json({ items, count: items.length, max: HANDLED_MAX });
    }
    const one = commentIdOf(q.target);
    if ("error" in one) return err(400, one.error);
    const item = (await state.handledList(OWNER)).find((e) => e.id === one.id) ?? null;
    return json({ id: one.id, handled: !!item, item });
  }

  if (req.method === "DELETE") {
    const q = queryTarget(url);
    if ("error" in q) return err(400, `${q.error} (nothing was removed)`);
    const one = commentIdOf(q.target ?? "");
    if ("error" in one) return err(400, one.error);
    // False only when it was not there: a removal that did not take throws (StateHost.handledForget), and is a 500.
    return (await state.handledForget(OWNER, one.id)) ? json({ ok: true, id: one.id }) : err(404, "that comment is not marked handled: nothing was removed", { id: one.id });
  }

  if (req.method === "POST") {
    const b = await readObject(req, MAX_BODY);
    if (!b) return err(400, "send a small JSON object");
    if ("target" in b && "targets" in b) return err(400, "give target or targets, not both");
    const targets: unknown[] | null = Array.isArray(b.targets) ? b.targets : "target" in b ? [b.target] : null;
    if (!targets || targets.length === 0) return err(400, 'give {"target": "<comment link or numeric ID>"} or {"targets": [...]}');
    if (targets.length > TARGETS_MAX) return err(400, `at most ${TARGETS_MAX} comments at a time`);
    const ids: string[] = [];
    for (const [at, t] of targets.entries()) {
      const one = commentIdOf(t);
      if ("error" in one) return err(400, `${one.error} (nothing was marked)`, { at });
      ids.push(one.id);
    }
    const r = await state.handledMark(OWNER, ids);
    if (!r.ok) return err(r.full ? 409 : 400, r.error);
    return json({ ok: true, added: r.added, already: r.already, items: r.items, count: r.count, max: HANDLED_MAX }, { status: r.added.length ? 201 : 200 });
  }

  return err(405, "method not allowed");
}
