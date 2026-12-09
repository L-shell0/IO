import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXPLORER, NETWORK, buildFeed, extractPayments, nameFor, openStore, processBlock, scan, writeFeed } from './service.js';

const LILITH = '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31';
const MEDUSA = '3XHJ3ZWhFThjkTtj7FbTc7rQrtWMGZ7qfAuwqtqyHcnsaZv4hW';
const SPONSOR = '3U1m4EhpixbWB3d4qqNZkTzapzcWFjVobwkV1kEyLjiQFGGrS1';
const h = n => n.toString(16).padStart(64, '0');

// Shape of the real testnet tx d55b206c... (sponsored transfer), JSON-decoded.
const transfer = (n, from, to, amount) => ({
  index: '0', energyCost: { value: '635', __type: 'ccd_energy' }, hash: h(n),
  type: 'accountTransaction', cost: '0', sender: from,
  sponsor: { cost: '7145078', sponsor: SPONSOR },
  transactionType: 'transfer', transfer: { tag: 'Transferred', amount, to },
});

test('extracts a sponsored transfer to the pay-to account', () => {
  const real = transfer(1, LILITH, MEDUSA, '1000000');
  assert.deepEqual(extractPayments(real, MEDUSA), [{ hash: h(1), from: LILITH, microCcd: '1000000' }]);
});

test('accepts SDK class-like values (bigint amounts, objects with address)', () => {
  const s = { ...transfer(2, LILITH, MEDUSA, 0), sender: { address: LILITH }, hash: { toString: () => h(2) },
    transfer: { tag: 'Transferred', amount: { microCcdAmount: 10_000_000n }, to: { address: MEDUSA } } };
  assert.deepEqual(extractPayments(s, MEDUSA), [{ hash: h(2), from: LILITH, microCcd: '10000000' }]);
});

test('ignores other receivers, other types, failed and unknown summaries', () => {
  assert.deepEqual(extractPayments(transfer(3, LILITH, LILITH, '1'), MEDUSA), []);
  assert.deepEqual(extractPayments({ ...transfer(4, LILITH, MEDUSA, '1'), transfer: undefined,
    transactionType: 'registerData', dataRegistered: { tag: 'DataRegistered' } }, MEDUSA), []);
  assert.deepEqual(extractPayments({ ...transfer(5, LILITH, MEDUSA, '1'), transactionType: 'failed' }, MEDUSA), []);
  assert.deepEqual(extractPayments({ type: 'accountCreation', hash: h(6) }, MEDUSA), []);
  assert.deepEqual(extractPayments(null, MEDUSA), []);
  assert.deepEqual(extractPayments({ ...transfer(7, LILITH, MEDUSA, '1'), transfer: { tag: 'ContractInitialized', to: MEDUSA } }, MEDUSA), []);
});

test('collects Transferred entries from an events array', () => {
  const s = { ...transfer(8, LILITH, MEDUSA, '1'), transfer: undefined, transactionType: 'update',
    events: [{ tag: 'Updated' }, { tag: 'Transferred', amount: '5', to: MEDUSA }] };
  assert.equal(extractPayments(s, MEDUSA)[0].microCcd, '5');
});

test('name mapping', () => {
  assert.equal(nameFor(LILITH), 'Lilith');
  assert.equal(nameFor(MEDUSA), 'Medusa');
  assert.equal(nameFor('3U1m4EhpixbWB3d4qqNZkTzapzcWFjVobwkV1kEyLjiQFGGrS1'), null);
});

async function* gen(items) { for (const i of items) yield i; }

test('dedupes a repeated hash', async () => {
  const store = openStore(':memory:');
  const ev = [transfer(1, LILITH, MEDUSA, '10000000')];
  assert.equal((await processBlock(store, { height: 10, time: 't', events: gen(ev), payTo: MEDUSA })).length, 1);
  assert.equal((await processBlock(store, { height: 10, time: 't', events: gen(ev), payTo: MEDUSA })).length, 0);
  assert.equal(store.totals().count, 1);
  assert.equal(store.totals().totalCcd, 10);
});

function fakeChain(blocks, finalized) {
  const calls = [];
  return { calls, finalizedHeight: async () => finalized,
    block: async height => { calls.push(height); return { time: `2026-12-09T00:00:${String(height % 60).padStart(2, '0')}Z`, events: gen(blocks[height] ?? []) }; } };
}

test('resumes from the stored height without gaps or duplicates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'live-'));
  const db = join(dir, 'x.sqlite');
  const blocks = { 5: [transfer(1, LILITH, MEDUSA, '10000000')], 7: [transfer(2, LILITH, MEDUSA, '10000000')] };
  let store = openStore(db);
  store.setLastHeight(4);
  const first = fakeChain(blocks, 6);
  await scan(store, first, { payTo: MEDUSA });
  assert.deepEqual(first.calls, [5, 6]);
  store.close();

  store = openStore(db);
  assert.equal(store.lastHeight(), 6);
  const second = fakeChain(blocks, 8);
  const seen = [];
  await scan(store, second, { payTo: MEDUSA, onMatch: p => seen.push(p.hash) });
  assert.deepEqual(second.calls, [7, 8]);
  assert.deepEqual(seen, [h(2)]);
  assert.equal(store.totals().count, 2);
  store.close();
  rmSync(dir, { recursive: true });
});

test('a failing block leaves the height unchanged so it is retried', async () => {
  const store = openStore(':memory:');
  store.setLastHeight(0);
  const chain = { finalizedHeight: async () => 2, block: async hh => { if (hh === 2) throw new Error('boom'); return { time: 't', events: gen([]) }; } };
  await assert.rejects(scan(store, chain, { payTo: MEDUSA }), /boom/);
  assert.equal(store.lastHeight(), 1);
});

test('atomic JSON output: shape, newest first, 50 cap, no temp files left', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'live-'));
  const out = join(dir, 'data', 'live-library.json');
  const store = openStore(':memory:');
  for (let i = 1; i <= 55; i++) {
    await processBlock(store, { height: 100 + i, time: `2026-12-09T00:00:${String(i).padStart(2, '0')}Z`,
      events: gen([transfer(i, i % 2 ? LILITH : '3NFGc61uFwSYaqcRzY5jQEzm3GpXph8jNmzRAxdF7fZdf6pvCD', MEDUSA, '10000000')]), payTo: MEDUSA });
  }
  writeFeed(out, buildFeed(store, { payTo: MEDUSA, now: new Date('2026-12-09T01:00:00Z') }));
  const feed = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(Object.keys(feed), ['updatedAt', 'payTo', 'network', 'lastHeight', 'count', 'totalCcd', 'items']);
  assert.equal(feed.updatedAt, '2026-12-09T01:00:00.000Z');
  assert.equal(feed.network, NETWORK);
  assert.equal(feed.payTo, MEDUSA);
  assert.equal(feed.lastHeight, 155);
  assert.equal(feed.count, 55);
  assert.equal(feed.totalCcd, 550);
  assert.equal(feed.items.length, 50);
  assert.deepEqual(feed.items.map(i => i.height), feed.items.map(i => i.height).sort((a, b) => b - a));
  assert.deepEqual(feed.items[0], { hash: h(55), height: 155, time: '2026-12-09T00:00:55Z', from: LILITH, name: 'Lilith',
    ccd: 10, explorer: EXPLORER + h(55) });
  assert.equal(feed.items[1].name, 'Eleven');
  assert.deepEqual(readdirSync(join(dir, 'data')), ['live-library.json']);
  rmSync(dir, { recursive: true });
});
