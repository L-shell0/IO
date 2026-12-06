import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, renameSync, statSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from '../src/admin.js';
import { startDaemon } from '../src/daemon.js';
import { TOOLS } from '../src/mcp.js';
import { adminCall } from '../src/server.js';
import { loadWallet } from '../src/wallets.js';
import { fixture, save, throwawayWallet } from './helpers.js';

async function daemon(t, f) {
  const d = await startDaemon({ dir: f.dir, chain: f.chain, badge: async () => true, now: f.now, log: (l) => f.logs.push(l) });
  f.cleanups.push(() => d.stop());
  const call = async (path, { token = f.tokens['agent-a'], body, headers = {}, method } = {}) => {
    const response = await fetch(`http://127.0.0.1:${d.port}${path}`, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { d, call };
}

test('a client token cannot approve, see other wallets or skip authentication', async (t) => {
  const f = fixture(t);
  const { d, call } = await daemon(t, f);
  assert.equal(d.engine.dir, f.dir);
  const held = (await call('/v1/payments', { body: f.pay('80') })).body;
  assert.equal(held.status, 'pending_approval');
  const id = held.paymentId;
  for (const path of [`/v1/payments/${id}/approve`, `/v1/payments/${id}`, '/v1/approve', '/approve']) {
    assert.equal((await call(path, { body: { command: 'approve', id } })).status, 404, path);
  }
  assert.equal((await call(`/v1/payments/${id}`, { token: f.tokens['agent-b'] })).status, 404);
  assert.equal((await call(`/v1/payments/${id}`, { token: null })).status, 401);
  assert.equal((await call(`/v1/payments/${id}`, { token: 'x'.repeat(43) })).status, 401);
  assert.equal((await call('/v1/balance', { headers: { origin: 'http://example.invalid' } })).status, 403);
  assert.equal((await call('/v1/payments', { body: { ...f.pay('1'), reason: 'x'.repeat(5000) } })).status, 413);
  assert.equal((await call('/v1/balance')).body.wallet, 'agent-a');
  // fetch() will not send a forged Host header, so use http directly.
  const rebound = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: d.port, path: '/v1/balance', headers: { host: 'attacker.invalid' } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(rebound, 403);
  assert.equal(d.engine.payments.get(id).status, 'pending_approval');
  assert.equal(f.chain.submitted.length, 0);
  assert.equal(statSync(join(f.dir, 'admin.sock')).mode & 0o077, 0);
  assert.equal(statSync(f.dir).mode & 0o077, 0);
});

test('operator approval through the admin socket shows the payment and needs a terminal', async (t) => {
  const f = fixture(t);
  const { call } = await daemon(t, f);
  const id = (await call('/v1/payments', { body: f.pay('80', { reason: 'new licence' }) })).body.paymentId;
  const terminal = (answer, isTTY = true) => {
    const input = new PassThrough();
    input.isTTY = isTTY;
    const output = new PassThrough();
    let seen = '';
    output.on('data', (c) => {
      seen += c;
      if (String(c).includes('Type "approve"')) setImmediate(() => input.write(`${answer}\n`));
    });
    return { input, output, text: () => seen };
  };
  await assert.rejects(run(['approve', id], { dir: f.dir, ...terminal('approve', false) }), /interactive terminal/);
  const no = terminal('yes');
  await run(['approve', id], { dir: f.dir, ...no });
  assert.match(no.text(), /not approved/);
  assert.equal(f.chain.submitted.length, 0);
  await assert.rejects(adminCall(f.dir, { command: 'approve', id }), /does not match/);
  await assert.rejects(adminCall(f.dir, { command: 'approve', id, expected: { wallet: 'agent-a', asset: 'CCD', amount: '8', payee: f.payee } }), /does not match/);
  const yes = terminal('approve');
  await run(['approve', id], { dir: f.dir, ...yes });
  assert.match(yes.text(), /0\.000080 CCD/);
  assert.match(yes.text(), new RegExp(`${f.payee}.*\\[shop\\]`));
  assert.match(yes.text(), /new licence/);
  assert.match(yes.text(), /signer   LIVE/);
  assert.match(yes.text(), /status   submitted/);
  assert.equal(f.chain.submitted.length, 1);
  await assert.rejects(run(['approve', id], { dir: f.dir, ...terminal('approve') }), /not waiting/);
  const report = terminal('');
  await run(['verify'], { dir: f.dir, ...report });
  assert.match(report.text(), /ledger ok/);
});

test('kill switch and policy changes apply to pending payments', async (t) => {
  const f = fixture(t);
  const { call } = await daemon(t, f);
  const id = (await call('/v1/payments', { body: f.pay('80') })).body.paymentId;
  await adminCall(f.dir, { command: 'kill' });
  const expected = { wallet: 'agent-a', asset: 'CCD', amount: '80', payee: f.payee };
  const result = await adminCall(f.dir, { command: 'approve', id, expected });
  assert.equal(result.status, 'refused');
  assert.match(result.why, /kill switch/);
  await adminCall(f.dir, { command: 'resume' });
  assert.equal((await call('/v1/payments', { body: f.pay('1') })).body.status, 'submitted');
  assert.equal(f.chain.submitted.length, 1);
});

test('the MCP server exposes three tools and works end to end with only its token', async (t) => {
  assert.deepEqual(TOOLS.map((tool) => tool.name), ['balance', 'request_payment', 'payment_status']);
  const f = fixture(t);
  const { d } = await daemon(t, f);
  save(join(f.dir, 'a.token'), f.tokens['agent-a']);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/mcp.js', import.meta.url))],
    { env: { HUB_PORT: String(d.port), HUB_TOKEN_FILE: join(f.dir, 'a.token') }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let next = 0;
  const rpc = async (method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++next, method, params })}\n`);
    return JSON.parse((await lines.next()).value);
  };
  const tool = async (name, args) => {
    const reply = await rpc('tools/call', { name, arguments: args });
    return reply.error ?? { ...JSON.parse(reply.result.content[0].text), isError: reply.result.isError };
  };
  assert.equal((await rpc('initialize', { protocolVersion: '2025-03-26' })).result.protocolVersion, '2025-03-26');
  assert.equal((await rpc('tools/list')).result.tools.length, 3);
  assert.equal((await tool('balance', {})).assets.CCD.balance, '1000');
  const paid = await tool('request_payment', { asset: 'CCD', amount: '5', payee: f.payee, reason: 'coffee', idempotency_key: 'order-0001' });
  assert.equal(paid.status, 'submitted');
  assert.equal((await tool('payment_status', { payment_id: paid.paymentId })).txHash, paid.txHash);
  assert.equal((await tool('payment_status', { payment_id: '../balance' })).isError, true);
  assert.equal((await tool('approve', { payment_id: paid.paymentId })).code, -32602);
});

test('loose permissions, links and unusable exports are refused', async (t) => {
  const f = fixture(t);
  const start = () => startDaemon({ dir: f.dir, chain: f.chain, log: () => {} });
  const key = join(f.dir, 'keys', 'agent-a.export');
  for (const [path, loose, tight] of [
    [f.dir, 0o750, 0o700], [join(f.dir, 'keys'), 0o755, 0o700], [key, 0o644, 0o600], [key, 0o660, 0o600],
    [join(f.dir, 'policy.json'), 0o644, 0o600], [join(f.dir, 'config.json'), 0o604, 0o600], [join(f.dir, 'clients.json'), 0o640, 0o600],
  ]) {
    chmodSync(path, loose);
    await assert.rejects(start(), /too open/, `${path} ${loose.toString(8)}`);
    chmodSync(path, tight);
  }
  renameSync(key, `${key}.real`);
  symlinkSync(`${key}.real`, key);
  await assert.rejects(start(), /symbolic links/);
  renameSync(`${key}.real`, key);

  const secret = f.wallets['agent-a'].signKey;
  for (const content of [`{"signKey":"${secret}" broken`, JSON.stringify(throwawayWallet('mainnet').export), `{"type":"x","v":1,"environment":"testnet","value":"${secret}"}`]) {
    save(key, content);
    assert.throws(() => loadWallet(f.dir, 'agent-a'), (error) => {
      assert.match(error.message, /not a usable testnet account export/);
      assert.ok(!`${error.message}${error.stack}`.includes(secret));
      return true;
    });
  }
  save(key, f.wallets['agent-a'].export);
  assert.throws(() => loadWallet(f.dir, '../config'), /invalid wallet alias/);
  f.chain.testnet = false;
  await assert.rejects(start(), /testnet/);
});

test('only one daemon per data directory', async (t) => {
  const f = fixture(t);
  await daemon(t, f);
  await assert.rejects(startDaemon({ dir: f.dir, chain: f.chain, log: () => {} }), /another daemon/);
});

test('a different local port in Host is accepted, as with an SSH forward', async (t) => {
  const f = fixture(t);
  const { d } = await daemon(t, f);
  const status = (host) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: d.port, path: '/v1/balance', headers: { host, authorization: `Bearer ${f.tokens['agent-a']}` } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(await status('127.0.0.1:19999'), 200);
  assert.equal(await status('localhost:8787'), 200);
  assert.equal(await status('127.0.0.1.attacker.invalid'), 403);
});

test('a lock left by a dead process is taken over', async (t) => {
  const f = fixture(t);
  save(join(f.dir, 'daemon.lock'), `${process.pid} some-earlier-boot`);
  await daemon(t, f);
});
