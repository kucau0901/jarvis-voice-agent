// The GitHub CI component as a standalone process: three routes and nothing else.
//
//   GET  /health   {"status":"ok"}
//   POST /github   a signed GitHub webhook delivery (github-ci.mjs), with the ledger
//   POST /mcp      the MCP endpoint Jarvis connects to, behind its own key
//
//   createHandler(config, { send, ledger })  Fetch Request in, Response out; no I/O of its own
//   configFromEnv(env)                       the config, from environment variables
//   createNodeServer(handler)                a node:http server for it, not yet listening
//
//   node server.mjs                          Node 22.13 or newer; see README.md
//
// Node 22 built-ins only.

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { handleGitHubCI, manifest, readCapped, validConfig } from "./github-ci.mjs";

/** The largest MCP message read. */
const MCP_LIMIT = 64 * 1024;
/** The most the Node adapter streams in for any request: a backstop above each route's own limit. */
const STREAM_LIMIT = 512 * 1024;
/** The only paths served. Anything else is 404, unread. */
const ROUTES = new Set(["/health", "/github", "/mcp"]);
/** Never used for routing or trust: the Host header is dropped. */
const ORIGIN = "http://github-ci.invalid";
/** Hop-by-hop headers, and Host, are not passed to the handler. */
const DROPPED = new Set(["host", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);

const KEY = /^[\x21-\x7e]{32,512}$/;
const ACCESS = /^[\x21-\x7e]{1,512}$/;
const BEARER = /^Bearer ([\x21-\x7e]{1,512})$/;
const VERSION = /^[\x21-\x7e]{1,32}$/;
const DEFAULT_VERSION = "2025-06-18";

const STATUS_TOOL = Object.freeze({
  name: "get_relay_status",
  description: "Whether this GitHub Actions failure relay is running. Reads nothing else and changes nothing.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
});
const MANIFEST_URI = "jarvis://manifest";

const text = (status, body) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const digest = (s) => createHash("sha256").update(s).digest();

/**
 * Throws, naming the field but never its value, unless the config is
 * complete: the five fields github-ci.mjs needs, an MCP key of its own, and
 * either both Cloudflare Access fields or neither.
 */
export function validateConfig(config) {
  if (!validConfig(config)) throw new Error("invalid config: repository, branch, webhookSecret, reportUrl or reportToken");
  const { mcpKey, webhookSecret, reportToken, cfAccessClientId: id, cfAccessClientSecret: secret } = config;
  if (typeof mcpKey !== "string" || !KEY.test(mcpKey)) throw new Error("invalid config: mcpKey (32 to 512 printable ASCII characters)");
  if (mcpKey === webhookSecret || mcpKey === reportToken) throw new Error("invalid config: mcpKey must differ from webhookSecret and reportToken");
  if ((id === undefined) !== (secret === undefined)) throw new Error("invalid config: cfAccessClientId and cfAccessClientSecret go together");
  if (id !== undefined && !config.reportUrl.startsWith("https://")) throw new Error("invalid config: Cloudflare Access credentials require an HTTPS report origin");
  if (id !== undefined && (typeof id !== "string" || !ACCESS.test(id) || typeof secret !== "string" || !ACCESS.test(secret))) {
    throw new Error("invalid config: cfAccessClientId or cfAccessClientSecret");
  }
}

/** The config from environment variables; an empty optional variable counts as unset. Throws as validateConfig does. */
export function configFromEnv(env) {
  const optional = (v) => (v === undefined || v === "" ? undefined : v);
  const config = {
    repository: env.CI_REPOSITORY,
    branch: env.CI_BRANCH,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
    reportUrl: env.JARVIS_REPORT_URL,
    reportToken: env.JARVIS_REPORT_TOKEN,
    allowLoopbackReport: env.ALLOW_LOOPBACK_REPORT === "1",
    mcpKey: env.MCP_KEY,
    cfAccessClientId: optional(env.CF_ACCESS_CLIENT_ID),
    cfAccessClientSecret: optional(env.CF_ACCESS_CLIENT_SECRET),
  };
  validateConfig(config);
  return config;
}

/**
 * The whole component, as a function of a Fetch Request. `send` is fetch's
 * shape and is only ever called for the configured report address; `ledger`
 * is ledger.mjs's (or anything with the same claim/accept), and is required.
 */
export function createHandler(config, { send = fetch, ledger } = {}) {
  validateConfig(config);
  if (!ledger || typeof ledger.claim !== "function" || typeof ledger.accept !== "function") throw new Error("a ledger is required");
  const { repository, branch, webhookSecret, reportUrl, reportToken, allowLoopbackReport, mcpKey, cfAccessClientId, cfAccessClientSecret } = config;
  const ci = { repository, branch, webhookSecret, reportUrl, reportToken, allowLoopbackReport };
  const expected = digest(mcpKey);

  /** Outbound: the exact report address only, redirects refused, Access credentials attached only there. */
  const outbound = (url, init) => {
    if (String(url) !== reportUrl) throw new Error("refused: not the report address");
    const headers = new Headers(init.headers);
    if (cfAccessClientId !== undefined) {
      headers.set("cf-access-client-id", cfAccessClientId);
      headers.set("cf-access-client-secret", cfAccessClientSecret);
    }
    return send(url, { ...init, headers, redirect: "error" });
  };

  /** The MCP key, compared in constant time over fixed-length digests. Independent of every other secret. */
  const authorized = (request) => {
    const given = BEARER.exec(request.headers.get("authorization") ?? "");
    return given !== null && timingSafeEqual(digest(given[1]), expected);
  };

  return async function handle(request) {
    const url = new URL(request.url);
    const route = url.search ? null : url.pathname;
    if (route === "/health") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
      return Response.json({ status: "ok" });
    }
    if (route === "/github") return handleGitHubCI(request, ci, outbound, ledger);
    if (route === "/mcp") {
      if (!authorized(request)) return text(401, "unauthorized");
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
      return mcp(request);
    }
    return text(404, "not found");
  };
}

const reply = (id, result) => Response.json({ jsonrpc: "2.0", id, result });
const refuse = (id, code, message, status = 200) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });

/**
 * MCP over Streamable HTTP without the stream, as the school does: one
 * JSON-RPC message per POST, one JSON object back, no session. Only the
 * methods below; no instructions are sent.
 */
async function mcp(request) {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MCP_LIMIT) return text(413, "too large");
  let body;
  try {
    body = await readCapped(request.body, MCP_LIMIT);
  } catch {
    return refuse(null, -32700, "parse error", 400);
  }
  if (!body) return text(413, "too large");
  let msg;
  try {
    msg = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return refuse(null, -32700, "parse error", 400);
  }
  if (!isObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return refuse(null, -32600, "one JSON-RPC 2.0 request per POST", 400);

  if (!Object.hasOwn(msg, "id")) {
    // A notification: only this one is taken.
    return msg.method === "notifications/initialized" ? new Response(null, { status: 202 }) : text(400, "notification not accepted");
  }
  const { id } = msg;
  if (!(Number.isSafeInteger(id) || (typeof id === "string" && id.length <= 128))) return refuse(null, -32600, "id is an integer or a short string", 400);
  if (msg.params !== undefined && !isObject(msg.params)) return refuse(id, -32602, "params is an object");
  const params = msg.params ?? {};

  switch (msg.method) {
    case "initialize": {
      const offered = params.protocolVersion;
      return reply(id, {
        protocolVersion: typeof offered === "string" && VERSION.test(offered) ? offered : DEFAULT_VERSION,
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "github-ci", version: "1.0.0" },
      });
    }
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { tools: [STATUS_TOOL] });
    case "tools/call":
      if (params.name !== STATUS_TOOL.name) return refuse(id, -32602, "unknown tool");
      if (params.arguments !== undefined && !isObject(params.arguments)) return refuse(id, -32602, "arguments is an object");
      return reply(id, { content: [{ type: "text", text: "The GitHub Actions failure relay is running." }], isError: false });
    case "resources/list":
      return reply(id, { resources: [{ uri: MANIFEST_URI, name: "Jarvis manifest", mimeType: "application/json" }] });
    case "resources/read":
      if (params.uri !== MANIFEST_URI) return refuse(id, -32602, "Resource not found");
      return reply(id, { contents: [{ uri: MANIFEST_URI, mimeType: "application/json", text: JSON.stringify(manifest) }] });
    default:
      return refuse(id, -32601, "method not found");
  }
}

/* ---------- the Node adapter ---------- */

/** The request body as a Fetch stream: the exact bytes, in order, errored past STREAM_LIMIT. */
function bodyStream(req) {
  let size = 0;
  let settled = false;
  const settle = (fn) => {
    if (!settled) {
      settled = true;
      fn();
    }
  };
  return new ReadableStream({
    start(controller) {
      req.on("data", (chunk) => {
        if (settled) return;
        size += chunk.length;
        if (size > STREAM_LIMIT) {
          req.pause();
          settle(() => controller.error(new Error("body too large")));
          return;
        }
        controller.enqueue(new Uint8Array(chunk));
        if (controller.desiredSize <= 0) req.pause();
      });
      req.on("end", () => settle(() => controller.close()));
      req.on("error", () => settle(() => controller.error(new Error("request failed"))));
      req.on("close", () => settle(() => controller.error(new Error("request closed"))));
    },
    pull() {
      req.resume();
    },
    cancel() {
      settled = true;
      req.pause();
    },
  });
}

/** A Node request as a Fetch Request at a fixed origin: the Host header is neither used nor passed on. */
function toRequest(req) {
  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (!DROPPED.has(name)) headers.append(name, req.rawHeaders[i + 1]);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(ORIGIN + req.url, { method: req.method, headers, ...(hasBody ? { body: bodyStream(req), duplex: "half" } : {}) });
}

async function write(res, response) {
  const body = response.body ? Buffer.from(await response.arrayBuffer()) : null;
  const headers = Object.fromEntries(response.headers);
  headers["cache-control"] = "no-store";
  headers["x-content-type-options"] = "nosniff";
  if (body) headers["content-length"] = String(body.length);
  res.writeHead(response.status, headers);
  res.end(body);
}

/** A node:http server for `handler`, with bounded headers and timeouts. Not listening yet. */
export function createNodeServer(handler) {
  const server = createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 10_000, requestTimeout: 30_000, keepAliveTimeout: 5_000 }, async (req, res) => {
    // A body left unread (a refusal, a 404) is not drained: the connection is closed instead.
    res.on("finish", () => {
      if (!req.complete) req.destroy();
    });
    try {
      if (!ROUTES.has(req.url)) return await write(res, text(404, "not found"));
      let request;
      try {
        request = toRequest(req);
      } catch {
        return await write(res, text(400, "bad request"));
      }
      await write(res, await handler(request));
    } catch {
      // No detail: it could carry a header or a body.
      console.error("github-ci: a request failed");
      if (!res.headersSent) await write(res, text(500, "error")).catch(() => res.destroy());
      else res.destroy();
    }
  });
  server.maxHeadersCount = 64;
  server.timeout = 30_000;
  return server;
}

/* ---------- run as a program ---------- */

if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  const { openLedger } = await import("./ledger.mjs");
  const env = process.env;
  let config;
  try {
    config = configFromEnv(env);
  } catch (e) {
    // validateConfig's messages name fields only, never values.
    console.error(`github-ci: ${e.message}`);
    process.exit(1);
  }
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("github-ci: invalid PORT");
    process.exit(1);
  }
  const ledger = openLedger(env.LEDGER_PATH ?? "/data/ledger.sqlite");
  const server = createNodeServer(createHandler(config, { send: fetch, ledger }));
  const stop = () =>
    server.close(() => {
      ledger.close();
      process.exit(0);
    });
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const bind = env.BIND_HOST ?? "127.0.0.1";
  if (bind !== "127.0.0.1" && bind !== "0.0.0.0") {
    console.error("github-ci: invalid BIND_HOST");
    process.exit(1);
  }
  server.listen(port, bind, () => console.log(`github-ci: listening on ${bind}:${port} (/health, /github, /mcp)`));
}
