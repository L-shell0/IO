import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { AccountAddress, CcdAmount, SequenceNumber, Transaction, TransactionExpiry, buildBasicAccountSigner, paymentCodec } from '../../x402-demo/src/seller.js';
import { TESTNET_CHAIN } from '../../src/constants.js';
import { buildProfile, sha256 } from './profile.js';
import { createOnboarding, openReceipts } from './service.js';

const account = seed => AccountAddress.fromBuffer(Buffer.alloc(32, seed));
const wallet = AccountAddress.toBase58(account(1));
const sponsor = AccountAddress.toBase58(account(2));
const token = 'A123456789';
const route = { network: TESTNET_CHAIN, scheme: 'exact', amount: '1000000', asset: 'CCD',
  payTo: AccountAddress.toBase58(account(3)), maxTimeoutSeconds: 120, extra: { feePayer: sponsor } };
const resource = { url: 'https://store.example/onboard' };
const report = {
  network: 'testnet', token_address: token, expected: { chain: TESTNET_CHAIN },
  on_chain: { owner_account: wallet, status: 'Active' },
  agent_uri: 'https://agent.example/card.json', http_status: 200, card_sha256: 'a'.repeat(64),
  badge_valid: true, checks: { on_chain_agent_found: true, hash_matches_on_chain: true },
};
const options = {
  facilitatorUrl: 'https://facilitator.example',
  fetcher: async (url, config) => {
    assert.equal(url.origin, 'https://agent-registry-mcp.concordium.com');
    assert.equal(url.searchParams.get('network'), 'testnet');
    assert.equal(config.redirect, 'error');
    return Response.json(report);
  },
};
const settlement = { success: true, payer: wallet, network: TESTNET_CHAIN, transaction: 'b'.repeat(64) };

test('issues an IO ID to the registered owner without a second lookup', async () => {
  const result = await buildProfile({ wallet, token }, {
    ...options,
    fetcher: async url => {
      assert.equal(url.pathname, `/v1/badge-check/${token}`);
      return Response.json(report);
    },
  });
  assert.equal(result.badge.ownerMatches, true);
  assert.ok(result.ioId);
});

test('does not issue an IO ID to an unrelated wallet with a valid badge', async () => {
  const result = await buildProfile({ wallet: sponsor, token }, {
    ...options,
    fetcher: async url => Response.json(url.pathname.startsWith('/v1/get-badge-JSON/') ? {
      network: 'testnet', token_address: token, status: 'Active', agent_uri: report.agent_uri,
      owner_account: wallet, agent_wallet: wallet,
    } : report),
  });
  assert.equal(result.ioId, null);
  assert.equal(result.badge.agentWalletMatches, false);
  assert.deepEqual(result.badge.missing.map(row => row.check), ['wallet_binding']);
});

test('reports broken card and wrong owner; does not issue an ID or FRIDAY details', async () => {
  const result = await buildProfile({ wallet, token }, {
    ...options, fetcher: async () => Response.json({ ...report, badge_valid: false,
      on_chain: { owner_account: sponsor }, checks: { hash_matches_on_chain: false } }),
  });
  assert.deepEqual(result.badge.missing.map(row => row.check), ['hash_matches_on_chain', 'wallet_binding']);
  assert.equal(result.ioId, null);
  assert.equal(result.friday, null);
});

test('HTTP flow with a test agent: challenge, verified payment, hashed profile, replay and outage', async t => {
  // The buyer owns the payment wallet; a separate account owns the token.
  const separateOwner = { ...report, on_chain: { owner_account: sponsor, status: 'Active' } };
  const walletRecord = { network: 'testnet', token_address: token, status: 'Active',
    agent_uri: report.agent_uri, owner_account: sponsor, agent_wallet: wallet };
  const signed = await Transaction.sign(Transaction.transfer({
    toAddress: AccountAddress.fromBase58(route.payTo), amount: CcdAmount.fromMicroCcd(1_000_000n),
  }).addMetadata({ sender: account(1), nonce: SequenceNumber.create(1n), expiry: TransactionExpiry.fromEpochSeconds(2_000_000_000n) })
    .addSponsor(account(2)).build(), buildBasicAccountSigner('aa'.repeat(32)));
  const transaction = JSON.parse(Transaction.toJSONString(signed));
  const payload = { x402Version: 2, resource, accepted: route, payload: { signedTransaction: transaction } };
  let settleCount = 0;
  let available = true;
  let settlementUnknown = false;
  const server = {
    buildPaymentRequirements: async () => [route],
    createPaymentRequiredResponse: async (accepts, resource, error) => ({ x402Version: 2, accepts, resource, error }),
    findMatchingRequirements: (requirements, payload) => requirements.find(item => item.amount === payload.accepted.amount),
    verifyPayment: async () => ({ isValid: true, payer: wallet }),
    settlePayment: async () => {
      settleCount++;
      if (settlementUnknown) throw new Error('timeout');
      return settlement;
    },
  };
  const receipts = openReceipts(':memory:');
  const http = createOnboarding({ server, route, resource, codec: paymentCodec, settle: true, receipts,
    profileOptions: {
      ...options,
      fetcher: async (url, config) => {
        if (!available) return Response.error();
        await options.fetcher(url, config);
        return Response.json(url.pathname.startsWith('/v1/get-badge-JSON/') ? walletRecord : separateOwner);
      },
    } });
  http.listen(0, '127.0.0.1');
  t.after(() => { http.close(); receipts.close(); });
  await once(http, 'listening');
  const url = `http://127.0.0.1:${http.address().port}/onboard`;
  const post = (input, payment) => fetch(url, {
    method: 'POST', body: JSON.stringify(input),
    headers: { 'content-type': 'application/json',
      ...(payment && { 'payment-signature': paymentCodec.encodePaymentSignatureHeader(payment) }) },
  });
  const input = { wallet, token };

  assert.equal((await post({ wallet: 'wrong', token })).status, 400);
  const challenge = await post(input);
  assert.equal(challenge.status, 402);
  assert.equal((await challenge.json()).accepts[0].amount, '1000000');
  assert.ok(challenge.headers.get('payment-required'));
  assert.equal((await post({ wallet: sponsor, token }, payload)).status, 403);
  available = false;
  assert.equal((await post(input, payload)).status, 503);
  assert.equal(settleCount, 0);

  available = true;
  const paid = await post(input, payload);
  assert.equal(paid.status, 200);
  assert.ok(paid.headers.get('payment-response'));
  const body = await paid.json();
  assert.equal(body.sha256, sha256(JSON.stringify(body.result)));
  assert.equal(body.result.ioId, `io:testnet:${sha256(JSON.stringify([TESTNET_CHAIN, token, wallet]))}`);
  assert.deepEqual(body.result.friday, {
    name: 'FRIDAY (proposed)', status: 'planned for mainnet',
    description: 'A proposed communication service for agents in IO.',
  });
  assert.equal(body.result.x402.seller.payTo, wallet);
  assert.equal(body.result.badge.ownerMatches, false);
  assert.equal(body.result.badge.agentWalletMatches, true);
  assert.equal(body.settlement.transaction, settlement.transaction);
  assert.equal((await post({ wallet, token: 'B123456789' }, payload)).status, 409);
  const reordered = Object.fromEntries(Object.entries(transaction).reverse());
  assert.deepEqual(await (await post(input, { ...payload, payload: { signedTransaction: reordered } })).json(), body);
  assert.equal(settleCount, 1);

  settlementUnknown = true;
  const next = { ...payload, payload: { signedTransaction: {
    ...transaction, header: { ...transaction.header, nonce: 2 },
  } } };
  assert.equal((await post(input, next)).status, 503);
  assert.equal((await post(input, next)).status, 409);
  assert.equal(settleCount, 2);
});
