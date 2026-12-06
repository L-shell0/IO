import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { AccountAddress } from '@concordium/web-sdk';
import { decodeTokenOperations } from '@concordium/web-sdk/plt';
import { AccountTransactionV0 } from '@concordium/web-sdk/transactions';
import { badgeChecker } from '../src/badge.js';
import { assertTestnetGenesis } from '../src/chain.js';
import { TESTNET_CHAIN, TESTNET_GENESIS_PREFIX } from '../src/constants.js';
import { fixture, randomAddress } from './helpers.js';

const signatureIsValid = (transaction, publicKey) => verify(null, AccountTransactionV0.signDigest(transaction), publicKey,
  Buffer.from(transaction.signature[0][0], 'hex'));

test('CCD and EUDemo transfers carry the requested values and a valid signature', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  await engine.request('agent-a', f.pay('7'));
  await engine.request('agent-a', f.pay('9', { asset: 'EUDemo' }));
  const [ccd, plt] = f.chain.submitted.map((s) => s.transaction);
  for (const tx of [ccd, plt]) {
    assert.equal(AccountAddress.toBase58(tx.header.sender), f.wallets['agent-a'].address);
    assert.ok(signatureIsValid(tx, f.wallets['agent-a'].publicKey));
  }
  assert.equal(ccd.payload.amount.microCcdAmount, 7n);
  assert.equal(AccountAddress.toBase58(ccd.payload.toAddress), f.payee);
  assert.equal(plt.payload.tokenId.value, 'EUDemo');
  const [operation, ...rest] = decodeTokenOperations(plt.payload.operations);
  assert.equal(rest.length, 0);
  assert.equal(operation.transfer.amount.value, 9n);
  assert.equal(operation.transfer.amount.decimals, 6);
  assert.equal(AccountAddress.toBase58(operation.transfer.recipient.address), f.payee);
});

test('dry run signs but never submits', async (t) => {
  const f = fixture(t, { config: { dryRun: true } });
  f.chain.submit = async () => assert.fail('dry run must not submit');
  const engine = f.engine();
  const result = await engine.request('agent-a', f.pay('10'));
  assert.equal(result.status, 'dry_run');
  assert.equal(result.dryRun, true);
  assert.match(result.txHash, /^[0-9a-f]{64}$/);
  const held = await engine.request('agent-a', f.pay('60'));
  const p = await engine.show(held.paymentId);
  assert.equal((await engine.approve(held.paymentId, p)).status, 'dry_run');
  await engine.reconcile();
});

test('only testnet', async (t) => {
  assert.doesNotThrow(() => assertTestnetGenesis(`${TESTNET_GENESIS_PREFIX}${'0'.repeat(32)}`));
  for (const other of ['9dd9ca4d19e9393877d2c44b70f89acbfc0883c2243e5eeaecc0d1cd0503f478', '', undefined]) {
    assert.throws(() => assertTestnetGenesis(other), /testnet/);
  }
  const f = fixture(t);
  const engine = f.engine();
  f.chain.testnet = false;
  const result = await engine.request('agent-a', f.pay('10'));
  assert.equal(result.status, 'error');
  assert.equal(result.txHash, undefined);
  assert.equal(f.chain.submitted.length, 0);
});

test('key material never reaches responses, logs or the ledger', async (t) => {
  const f = fixture(t);
  const engine = f.engine();
  const outputs = [await engine.request('agent-a', f.pay('10')), await engine.balance('agent-a'), await engine.list(true)];
  const everything = JSON.stringify(outputs, (_, v) => (typeof v === 'bigint' ? String(v) : v))
    + f.logs.join('\n') + readFileSync(join(f.dir, 'ledger.jsonl'), 'utf8');
  assert.ok(!everything.includes(f.wallets['agent-a'].signKey));
  assert.ok(!everything.includes(f.tokens['agent-a']));
  assert.ok(!readFileSync(join(f.dir, 'clients.json'), 'utf8').includes(f.tokens['agent-a']));
});

test('badge check needs a valid, active testnet badge owned by the same account', async () => {
  const account = randomAddress();
  const token = 'AbCdEfGh12345678';
  const good = { badge_valid: true, network: 'testnet', token_address: token, expected: { chain: TESTNET_CHAIN }, on_chain: { status: 'Active', owner_account: account } };
  const answer = (body, status = 200) => badgeChecker(async (url) => {
    assert.equal(url, `https://agent-registry-mcp.concordium.com/v1/badge-check/${token}?network=testnet`);
    return { status, json: async () => body };
  })(token, account);
  assert.equal(await answer(good), true);
  assert.equal(await answer(good, 500), false);
  assert.equal(await answer({ ...good, badge_valid: 'true' }), false);
  assert.equal(await answer({ ...good, network: 'mainnet' }), false);
  assert.equal(await answer({ ...good, token_address: 'other' }), false);
  assert.equal(await answer({ ...good, on_chain: { status: 'Revoked', owner_account: account } }), false);
  assert.equal(await answer({ ...good, on_chain: { status: 'Active', owner_account: randomAddress() } }), false);
  assert.equal(await answer(null), false);
  assert.equal(await badgeChecker(async () => { throw new Error('offline'); })(token, account), false);
  assert.equal(await badgeChecker(async () => assert.fail('no call'))('../x', account), false);
  assert.equal(await badgeChecker(async () => assert.fail('no call'))(undefined, account), false);
});
