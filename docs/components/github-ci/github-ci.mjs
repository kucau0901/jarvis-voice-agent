// Failed GitHub Actions workflow runs, reported to Jarvis as a component
// (docs/components.md, "The manifest" and "Reports"). This file is a request
// handler only: it starts no server and registers nothing. What it keeps is
// in the ledger it is given, if any (ledger.mjs); server.mjs runs it.
//
//   handleGitHubCI(request, config, send = fetch, ledger = null)
//                    one signed GitHub webhook delivery in, at most one report out
//   manifest         the event it declares
//   validConfig      whether a config is complete and well formed
//   readCapped       a body's bytes, read as a stream up to a limit
//
// Node 22 built-ins only. See README.md beside this file.

import { createHmac, timingSafeEqual } from "node:crypto";

/** The event this component reports, as it would be declared at jarvis://manifest. */
export const manifest = Object.freeze({
  jarvis: 1,
  events: Object.freeze([Object.freeze({ type: "ci_failed", says: "A GitHub Actions workflow run failed or timed out" })]),
});

/** The largest webhook body read; anything larger is refused unread past this point. */
const BODY_LIMIT = 256 * 1024;
/** The largest acknowledgement read back from Jarvis. */
const ACK_LIMIT = 8 * 1024;
/** How long the report to Jarvis may take, end to end. */
const REPORT_TIMEOUT_MS = 10_000;
/** The only path a report goes to: the existing Component Reports address. */
const REPORT_PATH = "/api/v1/component/events";
/** How much of the workflow's name is shown. */
const NAME_LIMIT = 80;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;
const TOKEN = /^[\x21-\x7e]{1,512}$/;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/;
const CONCLUSIONS = { failure: "failed", timed_out: "timed out" };

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const text = (status, body) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
const nothing = () => new Response(null, { status: 204 });

/** Every config field present, of the right shape, and bounded. Nothing is assumed for a missing one. */
export function validConfig(config) {
  if (!isObject(config)) return false;
  const { repository, branch, webhookSecret, reportUrl, reportToken } = config;
  if (typeof repository !== "string") return false;
  const [owner, repo, ...rest] = repository.split("/");
  if (rest.length || !OWNER.test(owner ?? "") || !REPO.test(repo ?? "") || repo === "." || repo === "..") return false;
  if (typeof branch !== "string" || !BRANCH.test(branch) || branch.includes("..") || branch.startsWith("/") || branch.endsWith("/")) return false;
  if (typeof webhookSecret !== "string" || webhookSecret.length < 16 || webhookSecret.length > 1024) return false;
  if (typeof reportToken !== "string" || !TOKEN.test(reportToken)) return false;
  if (typeof reportUrl !== "string") return false;
  let url;
  try {
    url = new URL(reportUrl);
  } catch {
    return false;
  }
  const trustedLocal = config.allowLoopbackReport === true && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port !== "";
  return url.href === reportUrl && (url.protocol === "https:" || trustedLocal) && !url.username && !url.password && url.pathname === REPORT_PATH && !url.search && !url.hash;
}

/** A body's bytes, read as a stream and stopped past `limit`: null when it is larger. */
export async function readCapped(stream, limit) {
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts, size);
}

/** The exact bytes signed with the shared secret, compared in constant time. */
function signedBy(secret, body, header) {
  const given = SIGNATURE.exec(header ?? "");
  if (!given) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const provided = Buffer.from(given[1], "hex");
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/** One line of someone else's words, as data: no control, format or separator characters, no double quotes, bounded. */
function oneLine(value, max) {
  if (typeof value !== "string") return "";
  const flat = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/"/g, "'").replace(/\s+/g, " ").trim();
  // Jarvis bounds report text in UTF-16 units, not Unicode code points.
  return flat.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trim();
}

/** Jarvis answered 200 with a bounded JSON acknowledgement that took the event, or already had it today. */
async function acknowledged(res) {
  if (!res || res.status !== 200) {
    void res?.body?.cancel().catch(() => {});
    return false;
  }
  const bytes = await readCapped(res.body, ACK_LIMIT);
  if (!bytes) return false;
  let ack;
  try {
    ack = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return false;
  }
  // The live contract counts a duplicate as taken too (lib/component-reports.ts).
  return isObject(ack) && ack.ok === true && Array.isArray(ack.refused) && ack.refused.length === 0 && ack.taken === 1;
}

/**
 * One GitHub webhook delivery. Answers:
 *   500 the config is not valid (nothing is read or sent)
 *   405 not POST
 *   413 the body is larger than 256 KiB
 *   401 not signed with the webhook secret
 *   400 signed, but not a JSON object, or a matching run without a safe run id and attempt
 *   204 signed and valid, but not a failed or timed-out run of the allowlisted repository and branch
 *   200 reported, and Jarvis acknowledged it (taken, or a same-day duplicate)
 *   502 the report was not acknowledged
 * With a ledger (ledger.mjs), the report's id is claimed there before
 * anything is sent, and also:
 *   200 "already reported": the ledger holds it as accepted; nothing is sent
 *   503 "unconfirmed": an earlier attempt was never confirmed (not
 *       acknowledged, failed, or cut short); nothing is sent until a person
 *       reconciles it
 *   503 "ledger unavailable": the claim could not be made; nothing is sent
 *   500 "reported, not recorded": Jarvis acknowledged it, but the ledger
 *       could not record that; it stays unconfirmed
 */
export async function handleGitHubCI(request, config, send = fetch, ledger = null) {
  if (!validConfig(config)) return text(500, "not configured");
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });

  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > BODY_LIMIT) return text(413, "too large");
  const signature = request.headers.get("x-hub-signature-256");
  if (!SIGNATURE.test(signature ?? "")) return text(401, "unauthorized");
  let body;
  try {
    body = await readCapped(request.body, BODY_LIMIT);
  } catch {
    return text(400, "bad request");
  }
  if (!body) return text(413, "too large");
  // Nothing of the body is looked at before this.
  if (!signedBy(config.webhookSecret, body, signature)) return text(401, "unauthorized");

  if (request.headers.get("x-github-event") !== "workflow_run") return nothing();
  let payload;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return text(400, "bad request");
  }
  if (!isObject(payload)) return text(400, "bad request");
  if (payload.action !== "completed") return nothing();
  const run = payload.workflow_run;
  if (!isObject(run) || !isObject(payload.repository)) return text(400, "bad request");
  if (payload.repository.full_name !== config.repository) return nothing();
  if (run.head_branch !== config.branch) return nothing();
  if (run.status !== "completed" || typeof run.conclusion !== "string" || !Object.hasOwn(CONCLUSIONS, run.conclusion)) return nothing();
  if (!positive(run.id) || !positive(run.run_attempt)) return text(400, "bad request");

  // The link is made here, from the allowlisted repository and the run id: the payload's own URLs are never read.
  const link = `https://github.com/${config.repository}/actions/runs/${run.id}`;
  const name = oneLine(run.name, NAME_LIMIT) || "(unnamed)";
  const event = {
    type: "ci_failed",
    level: "notice",
    id: `gha-${run.id}-${run.run_attempt}`,
    // Under the contract's 500 characters (at most 468): every part is bounded above.
    text: `GitHub Actions workflow "${name}" ${CONCLUSIONS[run.conclusion]} on branch ${config.branch} (run ${run.id}, attempt ${run.run_attempt}). ${link}`,
  };

  if (ledger) {
    // Claimed before sending, so a crash mid-send leaves it unconfirmed, never forgotten.
    let claim;
    try {
      claim = await ledger.claim(event.id);
    } catch {
      return text(503, "ledger unavailable");
    }
    if (claim === "accepted") return text(200, "already reported");
    if (claim !== "claimed") return text(503, "unconfirmed");
  }

  let reported = false;
  try {
    const res = await send(config.reportUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${config.reportToken}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ events: [event] }),
      redirect: "error",
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });
    reported = await acknowledged(res);
  } catch {
    // What went wrong upstream is not repeated: it may carry an address or a credential.
  }
  if (!reported) return text(502, "not reported");
  if (ledger) {
    try {
      await ledger.accept(event.id);
    } catch {
      return text(500, "reported, not recorded");
    }
  }
  return text(200, "reported");
}
