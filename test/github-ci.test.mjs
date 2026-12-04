import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { handleGitHubCI, manifest } from '../docs/components/github-ci/github-ci.mjs';
import { objectWith, settings } from './fake-object.ts';
import { fakeSchool, serve } from './fake-component.ts';
import { handleReport } from '../src/worker/routes/components.ts';

const config = {
  repository: 'example-org/example-repo', branch: 'main', webhookSecret: 'fixture-signing-secret',
  reportUrl: 'https://jarvis.example.com/api/v1/component/events', reportToken: 'fixture-component-token',
};
const base = {
  action: 'completed', repository: { full_name: config.repository }, workflow_run: {
    id: 42, run_attempt: 2, name: 'Build', head_branch: 'main', status: 'completed', conclusion: 'failure',
    html_url: 'https://untrusted.example/somewhere',
  },
};
function request(data = base, signatureOK = true, event = 'workflow_run') {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  const mac = createHmac('sha256', signatureOK ? config.webhookSecret : 'other-key').update(body).digest('hex');
  return new Request('https://component.example/github', { method: 'POST', headers: {
    'x-github-event': event, 'x-hub-signature-256': `sha256=${mac}`, 'content-type': 'application/json',
  }, body });
}
function monitor(reply = { ok: true, taken: 1, refused: [] }, status = 200) {
  const calls = [];
  return { calls, async send(url, init) { calls.push({ url: String(url), init }); return Response.json(reply, { status }); } };
}

test('declares the event and relays an authenticated failed run as a notice', async () => {
  assert.equal(manifest.jarvis, 1);
  assert.equal(manifest.events[0].type, 'ci_failed');
  const { calls, send } = monitor();
  const res = await handleGitHubCI(request(), config, send);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, config.reportUrl);
  assert.equal(init.method, 'POST');
  assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${config.reportToken}`);
  assert.equal(init.redirect, 'error');
  const { events: [event] } = JSON.parse(init.body);
  assert.equal(event.type, 'ci_failed');
  assert.equal(event.level, 'notice');
  assert.equal(event.id, 'gha-42-2');
  assert.match(event.text, /Build/);
  assert.match(event.text, /https:\/\/github\.com\/example-org\/example-repo\/actions\/runs\/42/);
  assert.doesNotMatch(event.text, /untrusted|fixture-/);
  assert.equal(event.actions, undefined);
});

test('wrong signature, invalid input and non-matching events never make an outbound request', async () => {
  const { calls, send } = monitor();
  assert.equal((await handleGitHubCI(request(base, false), config, send)).status, 401);
  assert.equal((await handleGitHubCI(request('{'), config, send)).status, 400);
  assert.equal((await handleGitHubCI(request({ ...base, workflow_run: { ...base.workflow_run, id: -5 } }), config, send)).status, 400);
  assert.equal((await handleGitHubCI(request({ ...base, repository: { full_name: 'another/project' } }), config, send)).status, 204);
  assert.equal((await handleGitHubCI(request({ ...base, workflow_run: { ...base.workflow_run, head_branch: 'dev' } }), config, send)).status, 204);
  assert.equal((await handleGitHubCI(request({ ...base, workflow_run: { ...base.workflow_run, conclusion: 'success' } }), config, send)).status, 204);
  assert.equal((await handleGitHubCI(request({ ...base, workflow_run: { ...base.workflow_run, conclusion: ['failure'] } }), config, send)).status, 204);
  assert.equal((await handleGitHubCI(request(base, true, 'ping'), config, send)).status, 204);
  assert.equal(calls.length, 0);
});

test('bounds input and keeps the same report ID on a repeated webhook', async () => {
  const { calls, send } = monitor();
  assert.equal((await handleGitHubCI(request(' '.repeat(257 * 1024)), config, send)).status, 413);
  await handleGitHubCI(request(), config, send);
  await handleGitHubCI(request(), config, send);
  assert.equal(JSON.parse(calls[0].init.body).events[0].id, JSON.parse(calls[1].init.body).events[0].id);
});

test('does not claim delivery on transport failure or a Jarvis refusal', async () => {
  const transport = await handleGitHubCI(request(), config, async () => { throw new Error('sensitive upstream error'); });
  assert.equal(transport.status, 502);
  assert.doesNotMatch(await transport.text(), /sensitive upstream error|fixture-/);
  const refused = monitor({ ok: true, taken: 0, refused: [{ index: 0, error: 'not declared' }] });
  assert.equal((await handleGitHubCI(request(), config, refused.send)).status, 502);
  const unconfirmed = monitor({ ok: true, taken: 0, refused: [] });
  assert.equal((await handleGitHubCI(request(), config, unconfirmed.send)).status, 502);
  // Jarvis increments `taken` even on a same-day replay; the wire receipt is identical.
  const duplicate = monitor();
  assert.equal((await handleGitHubCI(request(), config, duplicate.send)).status, 200);
  const throttled = monitor({ error: 'quota' }, 429);
  assert.equal((await handleGitHubCI(request(), config, throttled.send)).status, 502);
});

test('bounds report text in Jarvis units without truncating the run link', async () => {
  const repository = `${'a'.repeat(39)}/${'b'.repeat(100)}`;
  const branch = 'c'.repeat(100);
  const id = Number.MAX_SAFE_INTEGER;
  const fixture = { ...base, repository: { full_name: repository }, workflow_run: {
    ...base.workflow_run, head_branch: branch, id, run_attempt: id, name: `x\n\u202e${'😀'.repeat(80)}`,
  } };
  const { calls, send } = monitor();
  assert.equal((await handleGitHubCI(request(fixture), { ...config, repository, branch }, send)).status, 200);
  const { events: [event] } = JSON.parse(calls[0].init.body);
  assert.ok(event.text.length <= 500, event.text.length);
  assert.ok(event.text.endsWith(`/actions/runs/${id}`));
  assert.doesNotMatch(event.text, /[\n\u202e\uD800-\uDFFF]/u);
});

test('real Jarvis report route accepts a replay but records only one alert with no Hermes or model', async () => {
  const o = await objectWith([{ person: 'owner', name: 'Example Owner', role: 'admin', scopes: ['*'] }], {});
  const component = { ...fakeSchool('https://component.example/mcp'), manifest: JSON.stringify(manifest) };
  const restore = serve([component]);
  try {
    const env = o.envOf('owner');
    const { change, plug } = settings(env);
    const id = await plug('GitHub CI', component.url);
    await change('PATCH', { id, shares: { owner: { level: 'see', tell: true } } });
    const address = await o.jarvis.componentNewAddress(id, Date.now());
    assert.equal(typeof address, 'object', JSON.stringify(address));
    const after = [];
    const ctx = { waitUntil(p) { after.push(p); }, passThroughOnException() {} };
    const send = (url, init) => handleReport(new Request(url, init), env, ctx);
    const opts = { ...config, reportToken: address.token };
    for (let i = 0; i < 2; i++) {
      assert.equal((await handleGitHubCI(request(), opts, send)).status, 200);
      await Promise.all(after.splice(0));
    }
    assert.equal(o.told.length, 1);
    assert.match(o.told[0].text, /\/actions\/runs\/42/);
  } finally {
    restore();
  }
});
