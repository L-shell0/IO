import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  LIVE_TESTNET_EVIDENCE,
  canonicalJson,
  classifyHttpState,
  explorerTxUrl,
  isLoopbackHost,
} from '../state.js';
import { createLocalDemoServer } from '../server.js';
import { STATUS_LABELS, explorerTxUrl as publicExplorerTxUrl, renderStore } from '../../public-map/js/store-ux.js';

test('loopback guard accepts only loopback hosts and rejects public domains', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('lempyra.com'), false);
  assert.equal(isLoopbackHost('13ghosts.io'), false);
  assert.equal(isLoopbackHost(''), false);
});

test('x402 state machine classifies statuses and forbids repay on 409/502/503', () => {
  assert.equal(classifyHttpState(402, {}).state, 'challenge_402');
  assert.equal(classifyHttpState(402, {}).allowRepay, true);

  assert.equal(classifyHttpState(200, { settlement: { success: true } }).state, 'settled_200');
  assert.equal(classifyHttpState(200, { settlement: { settled: false } }).state, 'verified_only_200');

  assert.equal(classifyHttpState(403, {}).state, 'refused_403');
  assert.equal(classifyHttpState(403, {}).allowRepay, false);

  assert.equal(classifyHttpState(409, {}).state, 'reconcile_409');
  assert.equal(classifyHttpState(409, {}).allowRepay, false);

  assert.equal(classifyHttpState(502, {}).state, 'reconcile_5xx');
  assert.equal(classifyHttpState(502, {}).allowRepay, false);

  assert.equal(classifyHttpState(503, {}).allowRepay, false);
});

test('canonicalJson and explorerTxUrl produce deterministic safe outputs', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  assert.ok(explorerTxUrl(LIVE_TESTNET_EVIDENCE.screening.txHash)?.startsWith('https://testnet.ccdscan.io/'));
  assert.equal(explorerTxUrl('not-a-hash'), null);
  assert.equal(LIVE_TESTNET_EVIDENCE.onboarding.friday, 'FRIDAY (proposed)');
});

test('local-demo server serves static assets, blocks traversal, and proxies 127.0.0.1 stores', async (t) => {
  const mockScreening = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ service: 'screening' }));
    }
    if (!req.headers['payment-signature']) {
      const reqHeader = Buffer.from(JSON.stringify({ accepts: [{ amount: '2000000' }] })).toString('base64');
      res.writeHead(402, { 'content-type': 'application/json', 'payment-required': reqHeader });
      return res.end(JSON.stringify({ error: 'payment required' }));
    }
    res.writeHead(200, { 'content-type': 'application/json', 'payment-response': 'e30=' });
    res.end(JSON.stringify({ report: { ok: true }, sha256: 'a'.repeat(64), settlement: { success: true } }));
  });

  const mockOnboarding = createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(405, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'method not allowed' }));
    }
    res.writeHead(402, { 'content-type': 'application/json', 'payment-required': 'e30=' });
    res.end(JSON.stringify({ error: 'payment required' }));
  });

  mockScreening.listen(0, '127.0.0.1');
  mockOnboarding.listen(0, '127.0.0.1');
  await Promise.all([once(mockScreening, 'listening'), once(mockOnboarding, 'listening')]);

  const demo = createLocalDemoServer({
    screeningPort: mockScreening.address().port,
    onboardingPort: mockOnboarding.address().port,
  });
  demo.listen(0, '127.0.0.1');
  await once(demo, 'listening');
  t.after(() => {
    demo.close();
    mockScreening.close();
    mockOnboarding.close();
  });

  const base = `http://127.0.0.1:${demo.address().port}`;

  // Static index served
  const indexRes = await fetch(`${base}/`);
  assert.equal(indexRes.status, 200);
  assert.match(await indexRes.text(), /IO Market · Local Demo/);

  // Non-allowlisted / traversal paths rejected
  assert.equal((await fetch(`${base}/server.js`)).status, 404);
  assert.equal((await fetch(`${base}/../README.md`)).status, 404);

  // Health probe detects both local stores
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.loopback_only, true);
  assert.equal(health.stores.screening.reachable, true);
  assert.equal(health.stores.onboarding.reachable, true);

  // Proxy /api/screen -> 402 then 200
  const r402 = await fetch(`${base}/api/screen`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token_address: 'JyP9Y6W54Aht42HrfuxK5', chat_url: 'http://127.0.0.1:4099/chat' }),
  });
  assert.equal(r402.status, 402);
  assert.ok(r402.headers.get('payment-required'));

  const r200 = await fetch(`${base}/api/screen`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'payment-signature': 'mock-sig' },
    body: JSON.stringify({ token_address: 'JyP9Y6W54Aht42HrfuxK5', chat_url: 'http://127.0.0.1:4099/chat' }),
  });
  assert.equal(r200.status, 200);
  assert.ok(r200.headers.get('payment-response'));

  // Proxy /api/onboard -> 402
  const o402 = await fetch(`${base}/api/onboard`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet: '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31', token: 'JyP9Y6W54Aht42HrfuxK5' }),
  });
  assert.equal(o402.status, 402);
});

test('public-map market.json matches agreed 8-store schema, order, statuses, and zero local URLs', () => {
  const raw = readFileSync(new URL('../../public-map/data/market.json', import.meta.url), 'utf8');
  assert.doesNotMatch(raw, /127\.0\.0\.1|localhost|\/Users\//i);
  const market = JSON.parse(raw);

  assert.deepEqual(
    market.stores.map(s => s.id),
    ['screening', 'onboarding', 'audit', 'atelier', 'linder', 'mal', 'memory', 'diary'],
  );
  assert.deepEqual(
    market.stores.map(s => s.status),
    ['live', 'live', 'undecided', 'coming-soon', 'undecided', 'undecided', 'on-map', 'on-map'],
  );
  assert.equal(market.currencies[0].symbol, 'EUDemo');
  assert.equal(market.mainnet.friday, 'FRIDAY (proposed)');

  const screening = market.stores[0];
  const onboarding = market.stores[1];
  assert.equal(screening.priceCcd, 2);
  assert.equal(onboarding.priceCcd, 1);
  assert.ok(publicExplorerTxUrl(screening.txHash)?.includes(screening.txHash));
  assert.ok(publicExplorerTxUrl(onboarding.txHash)?.includes(onboarding.txHash));
  assert.ok(publicExplorerTxUrl(market.mainnet.x402DemoTxHash)?.includes(market.mainnet.x402DemoTxHash));
});

test('public-map store-ux.js is strictly read-only (no fetch/innerHTML) and exports renderStore', () => {
  const src = readFileSync(new URL('../../public-map/js/store-ux.js', import.meta.url), 'utf8')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|WebSocket|innerHTML/);
  assert.equal(typeof renderStore, 'function');
  assert.equal(STATUS_LABELS.live, 'LIVE · TESTNET');
});
