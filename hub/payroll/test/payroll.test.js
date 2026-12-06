// Mock badge check and mock node; no network, no keys, no wallet.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AccountAddress, CcdAmount, DataBlob, TransactionEventTag, TransactionKindString, TransactionSummaryType } from '@concordium/web-sdk';
import { CborMemo, TokenAmount, TokenHolder, TokenId, decodeTokenOperations } from '@concordium/web-sdk/plt';
import { Payload } from '@concordium/web-sdk/transactions';
import { verifyLedger } from '../../src/ledger.js';
import { randomAddress } from '../../test/helpers.js';
import { Payroll, loadRegistry } from '../claims.js';
import { matchPayment, readSummary } from '../confirm.js';
import { buildJob, memoFor } from '../job.js';
import { run } from '../review.js';
import { listen, reviewServer } from '../server.js';

// The page script is a classic browser script; load it the way a browser would.
const walletPayload = (() => {
  const module = { exports: {} };
  new Function('module', readFileSync(new URL('../page/wallet-payload.js', import.meta.url), 'utf8'))(module);
  return module.exports;
})();

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'p-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const treasury = randomAddress();
  const accounts = { 'agent-a': randomAddress(), 'agent-b': randomAddress() };
  const agent = (alias) => ({ account: accounts[alias], badgeToken: 'AbCdEfGh12345678', caps: { EUDemo: { perClaim: '100', perDay: '250' }, CCD: { perClaim: '100', perDay: '250' } } });
  const registry = { treasury, agents: { 'agent-a': agent('agent-a'), 'agent-b': agent('agent-b') } };
  const registryPath = join(root, 'registry.json');
  const write = () => writeFileSync(registryPath, JSON.stringify(registry));
  write();
  const s = { root, dir: join(root, 'data'), registryPath, registry, write, treasury, accounts, badgeOk: true, badgeCalls: [], result: { state: 'received' }, time: Date.parse('2026-12-05T12:00:00Z') };
  s.node = { async assertTestnet() {}, async outcome() { return s.result; } };
  s.payroll = new Payroll({ dir: s.dir, registryPath, node: s.node, now: () => new Date(s.time), badge: async (token, account) => { s.badgeCalls.push([token, account]); return s.badgeOk; } });
  let n = 0;
  s.claim = (extra = {}) => s.payroll.file({ alias: 'agent-a', title: 'wrote the parser', commit: (n += 1).toString(16).padStart(40, '0'), asset: 'EUDemo', amount: '100', ...extra });
  s.paidResult = (c, change = {}) => ({ state: 'finalized', success: true, sender: treasury, other: 0, blockHash: 'b'.repeat(64),
    transfers: [{ asset: c.asset, from: treasury, to: c.account, amount: c.amount, decimals: 6, memoHex: memoFor(c).toString(), ...change }] });
  s.toSigning = async (c) => {
    await s.payroll.approve(c.id, c);
    return s.payroll.prepare(c.id);
  };
  return s;
}

test('a good claim is pending, with the evidence hashed', async (t) => {
  const s = setup(t);
  const path = join(s.root, 'report.txt');
  writeFileSync(path, 'finished work');
  const c = await s.claim({ commit: undefined, file: path });
  assert.equal(c.status, 'pending');
  assert.equal(c.account, s.accounts['agent-a']);
  assert.match(c.evidenceSha256, /^[0-9a-f]{64}$/);
  assert.match(c.claimHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(s.badgeCalls[0], ['AbCdEfGh12345678', s.accounts['agent-a']]);
});

test('badge failure, wrong account, caps and duplicate evidence are refused', async (t) => {
  const s = setup(t);
  s.badgeOk = false;
  assert.match((await s.claim()).why, /badge/);
  s.badgeOk = true;
  assert.match((await s.claim({ account: randomAddress() })).why, /does not match/);
  assert.match((await s.claim({ amount: '101' })).why, /per-claim/);
  await assert.rejects(s.claim({ amount: '1.5' }), /base units/);
  await assert.rejects(s.claim({ alias: 'agent-z' }), /registry/);
  await assert.rejects(s.claim({ commit: 'abc1234' }), /full/);
  await assert.rejects(s.claim({ title: 'a\u001b[2J' }), /printable/);
  const first = await s.claim({ commit: 'A'.repeat(40) });
  assert.equal(first.status, 'pending');
  assert.match((await s.claim({ commit: 'a'.repeat(40) })).why, /already claimed/);
  assert.match((await s.claim({ commit: 'a'.repeat(40), alias: 'agent-b' })).why, /already claimed/);
  await s.claim();
  assert.equal((await s.claim({ amount: '50' })).status, 'pending');
  assert.match((await s.claim({ amount: '1' })).why, /daily cap/);
  assert.equal((await s.claim({ amount: '1', asset: 'CCD' })).status, 'pending');
  await s.payroll.reject(first.id);
  assert.equal((await s.claim({ commit: 'a'.repeat(40) })).status, 'pending', 'a rejected claim frees cap and evidence');
  s.time += 24 * 3600_000;
  assert.equal((await s.claim()).status, 'pending', 'the cap is per UTC day');
});

test('concurrent claims cannot exceed the daily cap or reuse evidence', async (t) => {
  const s = setup(t);
  const many = await Promise.all(Array.from({ length: 12 }, () => s.claim()));
  assert.equal(many.filter((c) => c.status === 'pending').length, 2);
  s.time += 24 * 3600_000;
  const same = await Promise.all(Array.from({ length: 6 }, () => s.claim({ commit: 'c'.repeat(40), amount: '1' })));
  assert.equal(same.filter((c) => c.status === 'pending').length, 1);
});

test('separate processes filing at once share one intact ledger', async (t) => {
  const s = setup(t);
  const module = fileURLToPath(new URL('../claims.js', import.meta.url));
  const script = `const { Payroll } = await import(${JSON.stringify(module)});
    const p = new Payroll({ dir: process.argv[1], registryPath: process.argv[2], badge: async () => true });
    await p.file({ alias: 'agent-a', title: 'x', commit: process.argv[3].repeat(40), asset: 'EUDemo', amount: '100' });`;
  await Promise.all(['1', '2', '3', '4', '5'].map((d) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, s.dir, s.registryPath, d])));
  const claims = s.payroll.list();
  assert.equal(claims.length, 5);
  assert.equal(claims.filter((c) => c.status === 'pending').length, 2);
  assert.equal(verifyLedger(s.dir).ok, true);
});

test('nothing reaches the wallet without approval, and only once', async (t) => {
  const s = setup(t);
  const c = await s.claim();
  await assert.rejects(s.payroll.prepare(c.id), /needs: approved/);
  assert.throws(() => s.payroll.approve(c.id, { ...c, amount: '1' }), /does not match/);
  s.badgeOk = false;
  await assert.rejects(s.payroll.approve(c.id, c), /badge/);
  s.badgeOk = true;
  await s.payroll.approve(c.id, c);
  s.registry.agents['agent-a'].account = randomAddress();
  s.write();
  await assert.rejects(s.payroll.prepare(c.id), /does not match/);
  s.registry.agents['agent-a'].account = s.accounts['agent-a'];
  s.write();
  const [one, two] = await Promise.allSettled([s.payroll.prepare(c.id), s.payroll.prepare(c.id)]);
  assert.deepEqual([one.status, two.status].sort(), ['fulfilled', 'rejected']);
  s.payroll.walletError(c.id, 'user rejected');
  assert.equal(s.payroll.get(c.id).status, 'signing', 'stays locked until the human releases it');
  assert.equal(s.payroll.release(c.id).status, 'approved');
});

test('settlement requires a finalized transfer that matches the claim', async (t) => {
  const s = setup(t);
  const c = await s.claim();
  await s.toSigning(c);
  assert.throws(() => s.payroll.submitted(c.id, 'nope'), /64 hex/);
  s.payroll.submitted(c.id, 'a'.repeat(64));
  assert.equal((await s.payroll.confirm(c.id)).status, 'submitted');
  s.result = { state: 'finalized', success: false, transfers: [], other: 0 };
  assert.equal((await s.payroll.confirm(c.id)).status, 'approved');
  await s.payroll.prepare(c.id);
  s.payroll.submitted(c.id, 'b'.repeat(64));
  for (const [change, why] of [[{ to: randomAddress() }, /recipient/], [{ amount: '99' }, /amount/], [{ asset: 'CCD' }, /asset/], [{ decimals: 2 }, /asset/],
    [{ from: randomAddress() }, /treasury/], [{ memoHex: undefined }, /memo/], [{ memoHex: CborMemo.fromString('claim:other').toString() }, /memo/]]) {
    s.result = s.paidResult(c, change);
    const checked = await s.payroll.confirm(c.id);
    assert.equal(checked.status, 'mismatch');
    assert.match(checked.why, why);
    s.payroll.submitted(c.id, 'b'.repeat(64));
  }
  s.result = { ...s.paidResult(c), other: 1 };
  assert.equal((await s.payroll.confirm(c.id)).status, 'mismatch');
  s.payroll.submitted(c.id, 'c'.repeat(64));
  s.result = s.paidResult(c);
  assert.equal((await s.payroll.confirm(c.id)).status, 'paid');
  assert.throws(() => s.payroll.release(c.id), /paid/);
  const next = await s.claim();
  await s.toSigning(next);
  assert.throws(() => s.payroll.submitted(next.id, 'c'.repeat(64)), /already recorded/);
});

// What the wallet's page script does with our arguments, reproduced with the SDK it is built from.
test('wallet arguments rebuild exactly the intended payload (EUDemo and CCD with memo)', async (t) => {
  const s = setup(t);
  const plt = await s.claim();
  const job = await s.toSigning(plt);
  const [sender, type, payload] = walletPayload.walletArgs(job);
  assert.equal(sender, s.treasury);
  assert.equal(type, 27);
  const overTheWire = JSON.parse(JSON.stringify(Payload.toJSON({ type, ...payload })));
  const rebuilt = Payload.fromJSON(overTheWire);
  assert.equal(rebuilt.tokenId.value, 'EUDemo');
  const [operation, ...others] = decodeTokenOperations(rebuilt.operations);
  assert.equal(others.length, 0);
  assert.equal(AccountAddress.toBase58(operation.transfer.recipient.address), plt.account);
  assert.equal(operation.transfer.amount.value, 100n);
  assert.equal(operation.transfer.amount.decimals, 6);
  assert.equal(CborMemo.parse(operation.transfer.memo), `claim:${plt.claimHash}`);
  assert.ok(Payload.serialize(rebuilt).length > 0);

  const ccd = await s.claim({ asset: 'CCD', amount: '42' });
  const [, memoType, transfer] = walletPayload.walletArgs(await s.toSigning(ccd));
  assert.equal(memoType, 22);
  assert.equal(transfer.amount.microCcdAmount, 42n);
  assert.equal(AccountAddress.toBase58(AccountAddress.fromBuffer(transfer.toAddress.decodedAddress)), ccd.account);
  const built = { type: 22, amount: CcdAmount.fromMicroCcd(transfer.amount.microCcdAmount), toAddress: AccountAddress.fromBuffer(transfer.toAddress.decodedAddress), memo: new DataBlob(transfer.memo.data) };
  assert.ok(Payload.serialize(built).length > 0);
  assert.equal(built.memo.toString(), memoFor(ccd).toString());
  assert.throws(() => walletPayload.walletArgs({ type: 3 }), /unsupported/);
});

test('chain events are read into comparable transfers', () => {
  const claim = { asset: 'EUDemo', amount: '7', account: randomAddress(), claimHash: 'd'.repeat(64) };
  const treasury = randomAddress();
  const holder = (a) => TokenHolder.fromAccountAddress(AccountAddress.fromBase58(a));
  const base = { type: TransactionSummaryType.AccountTransaction, sender: AccountAddress.fromBase58(treasury) };
  const token = { ...base, transactionType: TransactionKindString.TokenUpdate, events: [{ tag: TransactionEventTag.TokenTransfer, tokenId: TokenId.fromString('EUDemo'), from: holder(treasury), to: holder(claim.account), amount: TokenAmount.create(7n, 6), memo: memoFor(claim) }] };
  assert.deepEqual(matchPayment(claim, treasury, readSummary(token)), []);
  const ccdClaim = { ...claim, asset: 'CCD' };
  const ccd = { ...base, transactionType: TransactionKindString.TransferWithMemo, transfer: { to: AccountAddress.fromBase58(claim.account), amount: CcdAmount.fromMicroCcd(7n) }, memo: { memo: memoFor(claim).toString() } };
  assert.deepEqual(matchPayment(ccdClaim, treasury, readSummary(ccd)), []);
  assert.equal(readSummary({ ...base, transactionType: TransactionKindString.Failed, rejectReason: {} }).success, false);
  assert.equal(buildJob({ ...claim, id: 'x' }, treasury).type, 27);
});

test('the review page API needs the operator token and a same-origin request', async (t) => {
  const s = setup(t);
  const c = await s.claim();
  const { server, token } = reviewServer(s.payroll);
  const port = await listen(server, 0);
  t.after(() => { server.closeAllConnections(); server.close(); });
  assert.equal(server.address().address, '127.0.0.1');
  const call = (path, headers = {}, body) => new Promise((resolve) => {
    const request = http.request({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', headers }, (response) => {
      let text = '';
      response.on('data', (d) => { text += d; });
      response.on('end', () => resolve({ status: response.statusCode, text }));
    });
    request.end(body && JSON.stringify(body));
  });
  const approve = { expected: { account: c.account, asset: c.asset, amount: c.amount, claimHash: c.claimHash } };
  assert.equal((await call(`/api/claims/${c.id}/approve`, {}, approve)).status, 401);
  assert.equal((await call(`/api/claims/${c.id}/approve`, { 'x-operator': 'x'.repeat(token.length) }, approve)).status, 401);
  assert.equal((await call(`/api/claims/${c.id}/approve`, { 'x-operator': token, origin: 'http://example.invalid' }, approve)).status, 403);
  assert.equal((await call('/api/claims', { 'x-operator': token, host: 'attacker.invalid' })).status, 403);
  assert.equal(s.payroll.get(c.id).status, 'pending');
  assert.equal((await call(`/api/claims/${c.id}/approve`, { 'x-operator': token }, approve)).status, 200);
  assert.equal(JSON.parse((await call(`/api/claims/${c.id}/prepare`, { 'x-operator': token }, {})).text).sender, s.treasury);
  for (const path of ['/', '/page.js', '/wallet-payload.js']) assert.equal((await call(path)).status, 200);
  assert.equal((await call('/../registry.json', { 'x-operator': token })).status, 404);
});

test('CLI approval needs a terminal; ledger tampering stops everything', async (t) => {
  const s = setup(t);
  const c = await s.claim();
  const io = (answer, isTTY) => {
    const input = Object.assign(new PassThrough(), { isTTY });
    const output = new PassThrough();
    output.on('data', (d) => { if (String(d).includes('to confirm')) setImmediate(() => input.write(`${answer}\n`)); });
    return { input, output };
  };
  await assert.rejects(run(['approve', c.id], s.payroll, io('approve', false)), /terminal/);
  await run(['approve', c.id], s.payroll, io('no', true));
  assert.equal(s.payroll.get(c.id).status, 'pending');
  await run(['approve', c.id], s.payroll, io('approve', true));
  assert.equal(s.payroll.get(c.id).status, 'approved');
  const path = join(s.dir, 'ledger.jsonl');
  writeFileSync(path, readFileSync(path, 'utf8').replace('"amount":"100"', '"amount":"900"'));
  chmodSync(path, 0o600);
  assert.throws(() => s.payroll.list(), /ledger verification failed/);
  await assert.rejects(s.claim(), /ledger verification failed/);
});

test('the example registry only needs its placeholders filled', (t) => {
  const s = setup(t);
  const example = readFileSync(new URL('../registry.example.json', import.meta.url), 'utf8');
  assert.throws(() => loadRegistry(fileURLToPath(new URL('../registry.example.json', import.meta.url))), /treasury/);
  const path = join(s.root, 'filled.json');
  writeFileSync(path, example.replace('TREASURY_ACCOUNT_ADDRESS', s.treasury).replace('AGENT_ACCOUNT_ADDRESS', s.accounts['agent-a']).replace('AGENT_BADGE_TOKEN_ADDRESS', 'AbCdEfGh12345678'));
  assert.equal(loadRegistry(path).agents.size, 1);
});
