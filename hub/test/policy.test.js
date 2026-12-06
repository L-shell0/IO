import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { formatUnits, parseUnits } from '../src/units.js';
import { fixture, randomAddress, save } from './helpers.js';

test('amounts are strict integer base units', () => {
  for (const bad of [1, 1.5, '1.5', '-1', '+1', '01', '1e3', '0x10', '', ' 1', '0', null, undefined, '18446744073709551616']) {
    assert.throws(() => parseUnits(bad), `accepted ${String(bad)}`);
  }
  assert.equal(parseUnits('18446744073709551615'), (1n << 64n) - 1n);
  assert.equal(formatUnits(1500000n, 6), '1.500000');
  assert.equal(formatUnits(1n, 6), '0.000001');
});

test('default deny', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  const refused = async (wallet, body, why) => {
    const result = await engine.request(wallet, body);
    assert.equal(result.status, 'refused');
    assert.match(result.why, why);
  };
  await refused('agent-z', f.pay('10'), /no policy/);
  await refused('agent-a', f.pay('10', { payee: randomAddress() }), /allow list/);
  await refused('agent-a', f.pay('10', { payee: 'nonsense' }), /not a valid account/);
  await refused('agent-a', f.pay('10', { asset: 'DOGE' }), /asset/);
  await refused('agent-a', f.pay('10', { asset: '__proto__' }), /asset/);
  await refused('agent-a', f.pay('1.5'), /base units/);
  await refused('agent-a', f.pay(10), /base units/);
  await refused('agent-a', f.pay('101'), /per-payment/);
  await refused('agent-a', f.pay('10', { reason: 'hi\u001b[2Jthere' }), /printable/);
  await refused('agent-a', f.pay('10', { reason: 'abc‮def' }), /printable/);
  await refused('agent-a', f.pay('10', { reason: '' }), /printable/);
  assert.equal(f.chain.submitted.length, 0);
  await assert.rejects(engine.request('agent-a', { ...f.pay('10'), approved: true }), { status: 400 });
});

test('enabled flag, expiry, kill switch and broken policy all refuse', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  const why = async () => (await engine.request('agent-a', f.pay('1'))).why;
  f.policy.wallets['agent-a'].enabled = false;
  f.writePolicy();
  assert.match(await why(), /disabled/);
  f.policy.wallets['agent-a'].enabled = true;
  f.policy.wallets['agent-a'].expires = '2026-12-05T12:00:00Z';
  f.writePolicy();
  assert.match(await why(), /expired/);
  f.policy.wallets['agent-a'].expires = '2027-01-01T00:00:00Z';
  f.policy.killSwitch = true;
  f.writePolicy();
  assert.match(await why(), /kill switch/);
  f.policy.killSwitch = false;
  f.writePolicy();
  writeFileSync(join(f.dir, 'KILL'), '', { mode: 0o600 });
  assert.match(await why(), /kill switch/);
  (await import('node:fs')).unlinkSync(join(f.dir, 'KILL'));
  f.policy.wallets['agent-a'].requirePayeBadge = true; // typo must not silently disable a rule
  f.writePolicy();
  assert.match(await why(), /missing or invalid/);
  save(join(f.dir, 'policy.json'), '{ nope');
  assert.match(await why(), /missing or invalid/);
});

test('daily limit counts open payments, releases dead ones and resets by UTC day', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  const pending = await engine.request('agent-a', f.pay('100'));
  assert.equal(pending.status, 'pending_approval');
  assert.equal((await engine.request('agent-a', f.pay('100'))).status, 'pending_approval');
  assert.equal((await engine.request('agent-a', f.pay('50'))).status, 'submitted');
  assert.match((await engine.request('agent-a', f.pay('1'))).why, /daily/);
  assert.equal((await engine.request('agent-b', f.pay('1'))).status, 'submitted', 'limits are per wallet');
  assert.equal((await engine.request('agent-a', f.pay('1', { asset: 'EUDemo' }))).status, 'submitted', 'and per asset');
  await engine.reject(pending.paymentId);
  assert.equal((await engine.request('agent-a', f.pay('50'))).status, 'submitted');
  f.chain.result = { state: 'finalized', success: false };
  await engine.reconcile();
  assert.equal(engine.spentToday('agent-a', 'CCD'), 100n, 'failed transfers are released, the pending one stays');
  f.clock.time += 61 * 60_000;
  await engine.reconcile();
  assert.equal(engine.spentToday('agent-a', 'CCD'), 0n, 'unanswered approvals expire');
  f.chain.result = { state: 'finalized', success: true };
  await engine.request('agent-a', f.pay('50'));
  await engine.reconcile();
  assert.equal(engine.spentToday('agent-a', 'CCD'), 50n);
  f.clock.time += 24 * 3600_000;
  assert.equal(engine.spentToday('agent-a', 'CCD'), 0n);
});

test('concurrent requests cannot exceed the daily limit', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  const results = await Promise.all(Array.from({ length: 30 }, () => engine.request('agent-a', f.pay('50'))));
  assert.equal(results.filter((r) => r.status === 'submitted').length, 5);
  assert.equal(results.filter((r) => /daily/.test(r.why)).length, 25);
  assert.equal(f.chain.submitted.length, 5);
});

test('consecutive unfinalized payments get consecutive nonces', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  await engine.request('agent-a', f.pay('10'));
  await engine.request('agent-a', f.pay('10'));
  assert.deepEqual([...engine.payments.values()].map((p) => p.nonce), ['1', '2']);
});

test('badge rule fails closed', async (t) => {
  const f = fixture(t);
  f.policy.wallets['agent-a'].requirePayeeBadge = true;
  f.writePolicy();
  const engine = f.engine();
  f.badgeResult = false;
  assert.match((await engine.request('agent-a', f.pay('1'))).why, /badge/);
  f.badgeResult = true;
  assert.equal((await engine.request('agent-a', f.pay('1'))).status, 'submitted');
  const held = await engine.request('agent-a', f.pay('60'));
  f.badgeResult = false;
  const shown = await engine.show(held.paymentId);
  const approved = await engine.approve(held.paymentId, { wallet: shown.wallet, asset: shown.asset, amount: shown.amount, payee: shown.payee });
  assert.match(approved.why, /at approval: payee did not pass/);
});
