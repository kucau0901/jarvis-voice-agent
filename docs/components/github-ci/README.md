# GitHub Actions failures

A [component](../../components.md) that turns one signed GitHub
`workflow_run` webhook delivery into at most one
[report](../../components.md#reports) to Jarvis, and serves the MCP
endpoint Jarvis needs to approve it. A standalone Node 22 process (22.13 or
newer, for `node:sqlite`), built-ins only, no dependencies. It runs beside
Jarvis, not inside it.

| File | What it is |
| --- | --- |
| [github-ci.mjs](github-ci.mjs) | The webhook handler: `handleGitHubCI(request, config, send = fetch, ledger = null)`, `manifest`, `validConfig`, `readCapped` |
| [ledger.mjs](ledger.mjs) | `openLedger(path)`: the SQLite record of reports sent |
| [server.mjs](server.mjs) | `createHandler`, `configFromEnv`, `validateConfig`, `createNodeServer`, and the process itself |
| [Dockerfile](Dockerfile) | `node:22-alpine`, uid 1000, ledger in `/data` |

| | |
| --- | --- |
| Event | `ci_failed`, level `notice`, id `gha-<run id>-<attempt>`, no actions |
| Tool | `get_relay_status`, read-only: says the relay is running, nothing else |
| Kept | One ledger row per report id, never pruned |

## Routes

Only these three, at exactly these paths with no query; anything else is
`404` and its body is not read. The `Host` header is ignored.

| Route | |
| --- | --- |
| `GET /health` | `200 {"status":"ok"}`. Nothing else is said. |
| `POST /github` | The webhook, below. Authenticated by its HMAC signature. |
| `POST /mcp` | MCP, below. `Authorization: Bearer <MCP_KEY>`, compared in constant time; `401` without it, before anything else. |

## Environment

Checked at startup; with any one missing or malformed the process prints
which variable's field is wrong (never its value) and exits.

| Variable | Config field | |
| --- | --- | --- |
| `CI_REPOSITORY` | `repository` | The one allowlisted `owner/repo`. |
| `CI_BRANCH` | `branch` | The one allowlisted branch. |
| `GITHUB_WEBHOOK_SECRET` | `webhookSecret` | The webhook secret, at least 16 characters. |
| `JARVIS_REPORT_URL` | `reportUrl` | The component's address at Jarvis, as **Make its address** shows it: `https`, path exactly `/api/v1/component/events`. Example: `https://jarvis.example.com/api/v1/component/events`. |
| `JARVIS_REPORT_TOKEN` | `reportToken` | That address's token, sent only to `reportUrl`. |
| `MCP_KEY` | `mcpKey` | The key Jarvis presents at `/mcp`, typed in Settings → Components. 32 to 512 printable ASCII characters, and different from both secrets above. |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | `cfAccessClientId`, `cfAccessClientSecret` | Optional, both or neither (empty counts as unset). A Cloudflare Access service token for reaching Jarvis, if Jarvis sits behind Access. Sent as `CF-Access-Client-Id` / `CF-Access-Client-Secret` only on the report to exactly `reportUrl`, which never follows a redirect. |
| `ALLOW_LOOPBACK_REPORT` | `allowLoopbackReport` | Optional `1` for same-host reporting, permitting only `http://127.0.0.1:<port>/api/v1/component/events`. Do not configure Cloudflare Access credentials on this path. |
| `PORT` | | Default `8787`. |
| `BIND_HOST` | | Default `127.0.0.1`, including when running on the host network behind a local tunnel. Explicit `0.0.0.0` is for a private bridge with a reviewed port mapping. |
| `LEDGER_PATH` | | Default `/data/ledger.sqlite`. |

The three keys are independent: the webhook secret only checks GitHub, the
report token only reaches Jarvis, the MCP key only opens `/mcp`. No secret is
logged; the process logs that it is listening, and that a request failed,
with no detail.

## The webhook

As before ([github-ci.mjs](github-ci.mjs)): `POST` only; the body is read as
a stream and stopped past 256 KiB (`413`); the HMAC-SHA256 of the exact
bytes is checked with `timingSafeEqual` (`401`) before anything of the body
is looked at; only a completed `failure` or `timed_out` run of the
allowlisted repository and branch is reported (other signed deliveries are
`204`); the line is written by the handler, with a link it builds itself;
the report is posted with `redirect: "error"` and a 10 second timeout, and
counts as acknowledged only on `200` with `ok: true`, `taken: 1` and nothing
refused.

The server adds the ledger. Only once the signature, the repository and
branch, and the run id and attempt have passed is the report's id made, and
then it is claimed in the ledger, in one transaction (`INSERT OR IGNORE`),
before anything is sent:

| The ledger had | Then | Answer |
| --- | --- | --- |
| Nothing | This claim makes the row `unconfirmed`, and the report is sent. Acknowledged: the row becomes `accepted`. | `200 reported`, or `502 not reported` (the row stays `unconfirmed`) |
| `accepted` | Nothing is sent. | `200 already reported` |
| `unconfirmed` | Nothing is sent. | `503 unconfirmed` |
| (the claim failed) | Nothing is sent. | `503 ledger unavailable` |

If Jarvis acknowledged it but the row could not be updated, the answer is
`500 reported, not recorded` and the row stays `unconfirmed`.

### What this does not promise

- **Not exactly once.** `unconfirmed` means *unknown*: the report may have
  reached Jarvis (an acknowledgement lost, a crash after the send) or not.
  The relay never resends one by itself and never guesses. A redelivery of
  an `unconfirmed` id answers `503` until a person decides.
- **Not that anyone was told.** `accepted` means Jarvis took the report;
  who is told is Jarvis's decision.
- **No retries, no pruning.** Rows are kept for good: one per failed run
  attempt, a few hundred bytes each. Nothing deletes them but a person.

### Reconciling

Only by hand. For each `unconfirmed` row, check authoritative Jarvis delivery
records for that run. If acceptance is established, mark it `accepted`.
If non-acceptance is independently established and the operator approves a
replay, back up the ledger, then delete only that row and use GitHub redelivery.
Absence from a bounded recent-alert list is not proof; leave it unconfirmed
when the outcome is unknown. The image has no `sqlite3`; Node can do it:

```bash
docker exec github-ci node -e "
const db = new (require('node:sqlite').DatabaseSync)('/data/ledger.sqlite');
console.table(db.prepare(\"SELECT * FROM deliveries WHERE status = 'unconfirmed'\").all());"

# Jarvis has it:
docker exec github-ci node -e "
const db = new (require('node:sqlite').DatabaseSync)('/data/ledger.sqlite');
db.prepare(\"UPDATE deliveries SET status = 'accepted', accepted_at = ? WHERE id = ? AND status = 'unconfirmed'\").run(new Date().toISOString(), process.argv[1]);" gha-42-1

# Confirmed not accepted and approved for replay: delete this one row, then Redeliver.
docker exec github-ci node -e "
const db = new (require('node:sqlite').DatabaseSync)('/data/ledger.sqlite');
db.prepare(\"DELETE FROM deliveries WHERE id = ? AND status = 'unconfirmed'\").run(process.argv[1]);" gha-42-1
```

| Column | |
| --- | --- |
| `id` | `gha-<run id>-<attempt>` |
| `status` | `unconfirmed` or `accepted` |
| `claimed_at`, `accepted_at` | ISO times |

## MCP

Streamable HTTP as the [school](../school/) speaks it: one JSON-RPC
request per `POST`, one JSON object back, no session, no stream (`GET` is
`405`), at most 64 KiB.

| Method | Answer |
| --- | --- |
| `initialize` | The offered `protocolVersion` echoed (`2025-06-18` if none), `capabilities` `tools` and `resources`, no instructions. |
| `notifications/initialized` | `202`, no body. Any other notification is `400`. |
| `ping` | `{}` |
| `tools/list` | `get_relay_status` only. |
| `tools/call` | `get_relay_status`: "The GitHub Actions failure relay is running." Any other name is `-32602`. |
| `resources/list`, `resources/read` | `jarvis://manifest` only: the `ci_failed` event. |
| Anything else | `-32601` |

Malformed JSON, a batch, or a message without `jsonrpc: "2.0"` is `400` with
a JSON-RPC error.

## Build and run

```bash
docker build -t github-ci docs/components/github-ci
docker volume create github-ci-data
docker run -d --name github-ci -v github-ci-data:/data -p 127.0.0.1:8787:8787 -e BIND_HOST=0.0.0.0 \
  -e CI_REPOSITORY=example-org/example-repo -e CI_BRANCH=main \
  -e GITHUB_WEBHOOK_SECRET -e JARVIS_REPORT_URL=https://jarvis.example.com/api/v1/component/events \
  -e JARVIS_REPORT_TOKEN -e MCP_KEY \
  github-ci
```

Secrets are passed from the shell's environment (`-e NAME` with no value),
never typed into the command or the image. Consider pinning
`node:22-alpine` by digest.

Then, in **Settings → Components**: add it at its public
`https://…/mcp` address, type `MCP_KEY`, **Ask what it offers**, approve
`get_relay_status` and `ci_failed`, share it, **Make its address**, and
restart with that URL and token. In GitHub, point a `workflow_run` webhook
at `https://…/github` with the same secret.

## What it does not do

- **It changes no network.** It listens on `PORT` and calls only
  `reportUrl`. Making `/github` and `/mcp` reachable from GitHub and Jarvis
  (a tunnel, a proxy) is the operator's decision; nothing here opens one.
- **It writes nothing by itself** except its own ledger: no retries, no
  reconciliation, no resends.
- **It does not name failing jobs or steps**: the link leads to the run.

## Test

```bash
node --test test/github-ci.test.mjs
```
