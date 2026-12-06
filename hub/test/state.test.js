import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { verifyLedger } from '../src/ledger.js';
import { fixture, save } from './helpers.js';

test('totals, pending payments and idempotency survive a restart', async (t) => {
  const f = fixture(t);
  const first = f.engine();
  const request = f.pay('50');
  const sent = await first.request('agent-a', request);
  const held = await first.request('agent-a', f.pay('100'));
  await first.close();
  const second = f.engine();
  assert.equal(second.spentToday('agent-a', 'CCD'), 150n);
  assert.deepEqual(await second.request('agent-a', request), sent);
  assert.equal((await second.status('agent-a', held.paymentId)).status, 'pending_approval');
  assert.match((await second.request('agent-a', f.pay('100', { idempotencyKey: 'another-key-1' }))).why ?? '', /^$/);
  assert.match((await second.request('agent-a', f.pay('1'))).why, /daily/);
  assert.equal(f.chain.submitted.length, 1);
});

test('a crash around submission never re-sends and keeps the amount reserved', async (t) => {
  const f = fixture(t);
  const first = f.engine();
  const request = f.pay('50');
  f.chain.submit = () => new Promise(() => {}); // the process "dies" while submitting
  first.request('agent-a', request);
  while (![...first.payments.values()].some((p) => p.status === 'signed')) await new Promise((r) => setImmediate(r));
  first.ledger.close(); // not first.close(): its queue is stuck, as in a real crash
  f.chain.submit = async () => assert.fail('must not re-send');
  const second = f.engine();
  const again = await second.request('agent-a', request);
  assert.equal(again.status, 'unknown');
  assert.equal(second.spentToday('agent-a', 'CCD'), 50n);

  f.chain.result = { state: 'not_found' };
  f.chain.finalizedTime = f.now(); // chain not yet past the transaction expiry
  await second.reconcile();
  assert.equal((await second.status('agent-a', again.paymentId)).status, 'unknown');
  f.chain.finalizedTime = new Date(f.clock.time + 10 * 60_000);
  await second.reconcile();
  assert.equal((await second.status('agent-a', again.paymentId)).status, 'expired');
  assert.equal(second.spentToday('agent-a', 'CCD'), 0n);
});

test('a failed submission is unknown, then follows the chain to finalized', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  f.chain.failSubmit = true;
  const result = await engine.request('agent-a', f.pay('10'));
  assert.equal(result.status, 'unknown');
  f.chain.result = { state: 'committed' };
  await engine.reconcile();
  assert.equal((await engine.status('agent-a', result.paymentId)).status, 'committed');
  f.chain.result = { state: 'finalized', success: true };
  await engine.reconcile();
  assert.equal((await engine.status('agent-a', result.paymentId)).status, 'finalized');
});

test('idempotency', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  const request = f.pay('10');
  const [a, b] = await Promise.all([engine.request('agent-a', request), engine.request('agent-a', request)]);
  assert.equal(a.paymentId, b.paymentId);
  assert.equal(f.chain.submitted.length, 1);
  await assert.rejects(engine.request('agent-a', { ...request, amount: '11' }), { status: 409 });
  await assert.rejects(engine.request('agent-a', { ...request, reason: 'other' }), { status: 409 });
  assert.notEqual((await engine.request('agent-b', request)).paymentId, a.paymentId, 'keys are per wallet');
  await assert.rejects(engine.request('agent-a', { ...request, idempotencyKey: 'short' }), { status: 400 });
});

test('ledger tampering is detected and stops the engine', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  await engine.request('agent-a', f.pay('10'));
  await engine.request('agent-a', f.pay('20'));
  await engine.close();
  const path = join(f.dir, 'ledger.jsonl');
  const good = readFileSync(path, 'utf8');
  const head = readFileSync(join(f.dir, 'ledger.head'), 'utf8');
  assert.equal(verifyLedger(f.dir).ok, true);
  const lines = good.split('\n').slice(0, -1);
  const join_ = (list) => list.map((l) => `${l}\n`).join('');
  const cases = {
    edited: good.replace('"amount":"20"', '"amount":"2"'),
    'line removed': join_(lines.filter((_, i) => i !== 1)),
    reordered: join_([lines[1], lines[0], ...lines.slice(2)]),
    'tail cut': join_(lines.slice(0, -1)),
    'half a line': good.slice(0, -10),
    emptied: '',
    'extra field': good.replace('{"data"', '{"x":1,"data"'),
  };
  for (const [name, content] of Object.entries(cases)) {
    writeFileSync(path, content);
    assert.equal(verifyLedger(f.dir).ok, false, name);
    assert.throws(() => f.engine(), /ledger verification failed/, name);
  }
  writeFileSync(path, good);
  save(join(f.dir, 'ledger.head'), head);
  assert.equal(verifyLedger(f.dir).ok, true);
});
