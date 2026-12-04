import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { manifest } from '../docs/components/github-ci/github-ci.mjs';
import { openLedger } from '../docs/components/github-ci/ledger.mjs';
import { createHandler, createNodeServer, configFromEnv } from '../docs/components/github-ci/server.mjs';

const config = {
  repository: 'example-org/example-repo', branch: 'main', webhookSecret: 'test-github-webhook-secret',
  reportUrl: 'https://jarvis.example.com/api/v1/component/events', reportToken: 'test-jarvis-report-token',
  mcpKey: 'test-mcp-key-distinct-from-other-secrets', cfAccessClientId: 'test-cf-id', cfAccessClientSecret: 'test-cf-secret',
};
const allowed = { action: 'completed', repository: { full_name: config.repository }, workflow_run: {
  id: 42, run_attempt: 2, head_branch: 'main', name: 'Example build', status: 'completed', conclusion: 'failure',
} };
const signed = (body, key = config.webhookSecret) => ({ 'x-github-event': 'workflow_run', 'content-type': 'application/json',
  'x-hub-signature-256': 'sha256=' + createHmac('sha256', key).update(body).digest('hex') });
const github = (fixture = allowed, key) => {
  const body = JSON.stringify(fixture);
  return new Request('http://test.invalid/github', { method: 'POST', body, headers: signed(body, key) });
};
const rpc = (method, params = {}, key = config.mcpKey) => new Request('http://test.invalid/mcp', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
const accepted = () => Response.json({ ok: true, taken: 1, refused: [] });

function temporaryLedger(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-ci-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'ledger.sqlite');
}

test('configured MCP readback requires its own key and publishes only the CI manifest and read-only tool', async (t) => {
  const ledger = openLedger(temporaryLedger(t));
  t.after(() => ledger.close());
  const handler = createHandler(config, { ledger, send: async () => assert.fail('MCP may not call the report endpoint') });
  const health = await handler(new Request('http://test.invalid/health'));
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.equal((await handler(rpc('tools/list', {}, config.reportToken))).status, 401);
  assert.equal((await handler(rpc('tools/list', {}, config.webhookSecret))).status, 401);
  const initialized = await (await handler(rpc('initialize', { protocolVersion: '2025-03-26' }))).json();
  assert.equal(initialized.result.protocolVersion, '2025-03-26');
  const m = await (await handler(rpc('resources/read', { uri: 'jarvis://manifest' }))).json();
  assert.deepEqual(JSON.parse(m.result.contents[0].text), manifest);
  const tools = await (await handler(rpc('tools/list'))).json();
  assert.equal(tools.result.tools.length, 1);
  assert.equal(tools.result.tools[0].annotations.readOnlyHint, true);
  assert.ok((await (await handler(rpc('tools/call', { name: 'unknown' }))).json()).error);
  assert.equal((await handler(new Request('http://test.invalid/other'))).status, 404);
  assert.throws(() => configFromEnv({}), /invalid config/);
});

test('same-host HTTP reporting is opt-in, limited to literal loopback, with no Access credentials', async (t) => {
  const ledger = openLedger(temporaryLedger(t));
  t.after(() => ledger.close());
  const { cfAccessClientId, cfAccessClientSecret, ...base } = config;
  const reportUrl = 'http://127.0.0.1:18787/api/v1/component/events';
  assert.throws(() => createHandler({ ...base, reportUrl }, { ledger }), /invalid config/);
  assert.throws(() => createHandler({ ...config, reportUrl, allowLoopbackReport: true }, { ledger }), /require an HTTPS/);
  assert.throws(() => createHandler({ ...base, reportUrl: reportUrl.replace('127.0.0.1', 'jarvis.example.com'), allowLoopbackReport: true }, { ledger }), /invalid config/);
  const handler = createHandler({ ...base, reportUrl, allowLoopbackReport: true }, {
    ledger, send: async (url, init) => {
      assert.equal(url, reportUrl);
      assert.equal(new Headers(init.headers).get('cf-access-client-secret'), null);
      assert.equal(init.redirect, 'error');
      return accepted();
    },
  });
  assert.equal((await handler(github())).status, 200);
});

test('SQL ledger suppresses concurrent and later replay after reopen, and keeps unconfirmed deliveries visible', async (t) => {
  const path = temporaryLedger(t);
  let ledger = openLedger(path);
  t.after(() => ledger.close());
  let sent = 0;
  let finish;
  let started;
  const inflight = new Promise((resolve) => { started = resolve; });
  const firstSend = new Promise((resolve) => { finish = resolve; });
  const send = async (url, init) => {
    sent++;
    assert.equal(url, config.reportUrl);
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('cf-access-client-id'), config.cfAccessClientId);
    assert.equal(new Headers(init.headers).get('cf-access-client-secret'), config.cfAccessClientSecret);
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${config.reportToken}`);
    started();
    return firstSend;
  };
  let handler = createHandler(config, { ledger, send });
  assert.equal((await handler(github(allowed, 'wrong-secret'))).status, 401);
  const pending = handler(github());
  await inflight;
  assert.equal((await handler(github())).status, 503);
  finish(accepted());
  assert.equal((await pending).status, 200);
  assert.equal(sent, 1);
  ledger.close();
  ledger = openLedger(path);
  handler = createHandler(config, { ledger, send: async () => { sent++; return Response.json({ ok: false }, { status: 503 }); } });
  assert.equal(await (await handler(github())).text(), 'already reported');
  assert.equal(sent, 1);
  const next = { ...allowed, workflow_run: { ...allowed.workflow_run, run_attempt: 3 } };
  assert.equal((await handler(github(next))).status, 502);
  ledger.close();
  ledger = openLedger(path);
  handler = createHandler(config, { ledger, send: async () => { sent++; return accepted(); } });
  assert.equal((await handler(github(next))).status, 503);
  assert.equal(sent, 2);
});

test('real HTTP handles exact raw webhook bytes and refuses a large chunked body', async (t) => {
  const ledger = openLedger(temporaryLedger(t));
  const bodies = [];
  const server = createNodeServer(createHandler(config, { ledger, send: async (_url, init) => { bodies.push(init.body); return accepted(); } }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); ledger.close(); });
  const port = server.address().port;
  // JSON's insignificant whitespace is still covered by the signature.
  const body = JSON.stringify(allowed, null, 2) + '\n';
  const raw = await fetch(`http://127.0.0.1:${port}/github`, { method: 'POST', headers: signed(body), body });
  assert.equal(raw.status, 200);
  assert.equal(bodies.length, 1);
  assert.equal((await fetch(`http://127.0.0.1:${port}/github`, { method: 'POST', headers: signed(body.trim()), body })).status, 401);
  const chunk = 'x'.repeat(1024);
  const big = chunk.repeat(260);
  const response = await new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path: '/github', method: 'POST', headers: signed(big) }, (r) => { r.resume(); resolve(r.statusCode); });
    req.on('error', reject);
    for (let i = 0; i < 260; i++) req.write(chunk);
    req.end();
  });
  assert.equal(response, 413);
  assert.equal(bodies.length, 1);
});
