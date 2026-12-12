import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import {
  AccountRole, address, appendTransactionMessageInstructions, blockhash,
  createTransactionMessage, generateKeyPairSigner, getBase58Decoder,
  getBase64EncodedWireTransaction, partiallySignTransactionMessageWithSigners,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import * as codec from '@x402/core/http';
import { createLibrary, openReceipts } from '../../stores/library/service.js';
import { finalizedSolanaPayment, matchesSolanaPayment, solanaPaymentKey, solanaRoute } from '../src/solana.js';

const payer = await generateKeyPairSigner();
const seller = await generateKeyPairSigner();
const stranger = await generateKeyPairSigner();
const transferSignature = getBase58Decoder().decode(new Uint8Array(64).fill(23));
const route = solanaRoute(seller.address);
const feePayer = (await generateKeyPairSigner()).address;

async function signedWire(signer) {
  let message = createTransactionMessage({ version: 0 });
  message = setTransactionMessageFeePayer(feePayer, message);
  message = setTransactionMessageLifetimeUsingBlockhash({
    blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 100n,
  }, message);
  message = appendTransactionMessageInstructions([{
    programAddress: address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    accounts: [{ address: signer.address, role: AccountRole.READONLY_SIGNER, signer }],
    data: new TextEncoder().encode('fixture'),
  }], message);
  return getBase64EncodedWireTransaction(await partiallySignTransactionMessageWithSigners(message));
}

async function start(t, { verifiedPayer = payer.address, finalizes = true, facilitatorSuccess = true } = {}) {
  const required = { scheme: route.scheme, network: route.network, payTo: route.payTo,
    ...route.price, maxTimeoutSeconds: route.maxTimeoutSeconds, extra: { feePayer } };
  const resource = { url: 'http://127.0.0.1/borrow' };
  const counters = { verifies: 0, settles: 0, finality: 0 };
  const server = {
    buildPaymentRequirements: async () => [required],
    createPaymentRequiredResponse: async (accepts, resource, error) => ({ x402Version: 2, accepts, resource, error }),
    findMatchingRequirements: () => required,
    verifyPayment: async () => { counters.verifies++; return { isValid: true, payer: verifiedPayer }; },
    settlePayment: async () => {
      counters.settles++;
      return { success: facilitatorSuccess, payer: verifiedPayer, network: route.network, transaction: transferSignature };
    },
  };
  const payment = {
    payer: payer.address,
    key: payload => solanaPaymentKey(payload, payer.address),
    matches: offer => matchesSolanaPayment(offer, route),
    async reconcile(signature, _key, attempts) {
      counters.finality++;
      if ((finalizes || attempts === 1) && signature === transferSignature) {
        return { success: true, payer: verifiedPayer, network: route.network, transaction: signature };
      }
      return null;
    },
  };
  const receipts = openReceipts(':memory:');
  const listener = createLibrary({ server, payment, route, resource, receipts, codec, settle: true })
    .listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(async () => {
    await new Promise(resolve => listener.close(resolve));
    receipts.close();
  });
  const signed = await signedWire(payer);
  const post = ({ offer, tx = signed, chapter = 1, recovery } = {}) => fetch(`http://127.0.0.1:${listener.address().port}/borrow`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(recovery && { 'X-IO-SETTLEMENT': recovery }),
      ...(offer && { 'payment-signature': codec.encodePaymentSignatureHeader({
        x402Version: 2, resource, accepted: { ...required, ...offer }, payload: { transaction: tx },
      }) }),
    },
    body: JSON.stringify({ book: 'art-of-war', chapter }),
  });
  return { post, counters };
}

test('unpaid Library request advertises a 402 with the official devnet USDC mint', async t => {
  const { post, counters } = await start(t);
  const res = await post();
  assert.equal(res.status, 402);
  const { accepts } = codec.decodePaymentRequiredHeader(res.headers.get('payment-required'));
  assert.equal(accepts[0].network, 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1');
  assert.equal(accepts[0].asset, '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
  assert.equal(accepts[0].amount, '5000');
  assert.equal(counters.settles, 0);
});

test('incorrect amount or mint is rejected before verification and settlement', async t => {
  const { post, counters } = await start(t);
  assert.equal((await post({ offer: { amount: '4999' } })).status, 402);
  assert.equal((await post({ offer: { asset: seller.address } })).status, 402);
  assert.deepEqual(counters, { verifies: 0, settles: 0, finality: 0 });
});

test('wrong transaction signer and wrong facilitator payer are rejected', async t => {
  const { post, counters } = await start(t, { verifiedPayer: stranger.address });
  assert.equal((await post({ offer: {}, tx: await signedWire(stranger) })).status, 403);
  assert.equal(counters.verifies, 0);
  assert.equal((await post({ offer: {} })).status, 403);
  assert.equal(counters.settles, 0);
});

test('concurrent and later retries settle once and cannot buy another chapter', async t => {
  const { post, counters } = await start(t);
  const responses = await Promise.all([post({ offer: {} }), post({ offer: {} })]);
  for (const response of responses) assert.ok([200, 409].includes(response.status));
  const first = responses.find(res => res.status === 200);
  assert.equal((await first.json()).settlement.transaction, transferSignature);
  const replay = await post({ offer: {} });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).settlement.transaction, transferSignature);
  assert.equal((await post({ offer: {}, chapter: 2 })).status, 409);
  assert.equal(counters.settles, 1);
});

test('normal checkout uses finalized proof even if the facilitator reports failure with a signature', async t => {
  const { post, counters } = await start(t, { facilitatorSuccess: false });
  const response = await post({ offer: {} });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).settlement.transaction, transferSignature);
  assert.equal(counters.settles, 1);
});

test('unconfirmed settlement withholds the chapter and recovers once the same signature finalizes', async t => {
  const { post, counters } = await start(t, { finalizes: false });
  const unresolved = await post({ offer: {} });
  assert.equal(unresolved.status, 502);
  assert.equal((await unresolved.json()).text, undefined);
  assert.equal((await post({ offer: {} })).status, 409);
  assert.equal((await post({ offer: {}, recovery: 'incorrect' })).status, 409);
  assert.equal((await post({ offer: {}, chapter: 2, recovery: transferSignature })).status, 409);
  assert.equal((await post({ offer: {}, recovery: transferSignature })).status, 200);
  assert.equal((await post({ offer: {} })).status, 200);
  assert.equal(counters.settles, 1);
});

test('finalized RPC proof verifies buyer, seller, mint and exact token balance changes', async () => {
  const wire = await signedWire(payer);
  const key = await solanaPaymentKey({ payload: { transaction: wire } }, payer.address);
  let lookups = 0;
  const token = (owner, amount) => ({ owner, mint: route.price.asset, uiTokenAmount: { amount } });
  const result = {
    transaction: { signatures: [transferSignature], message: { accountKeys: [{ signer: true, pubkey: payer.address }] } },
    meta: { err: null, preTokenBalances: [token(payer.address, '20000')],
      postTokenBalances: [token(payer.address, '15000'), token(seller.address, '5000')] },
  };
  const fetcher = async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.method, 'getTransaction');
    assert.equal(request.params[1].commitment, 'finalized');
    if (request.params[1].encoding === 'base64') return Response.json({ result: { transaction: [wire, 'base64'] } });
    lookups++;
    return Response.json({ result: lookups === 1 ? null : result });
  };
  const check = (paymentKey = key) => finalizedSolanaPayment(transferSignature, route, payer.address, {
    fetcher, attempts: 2, delayMs: 0, key: paymentKey,
  });
  assert.equal(await check(), true);
  assert.equal(lookups, 2);
  assert.equal(await check('0'.repeat(64)), false);
  result.meta.postTokenBalances[1].uiTokenAmount.amount = '4999';
  assert.equal(await check(), false);
  result.meta.postTokenBalances[1] = { ...token(seller.address, '5000'), mint: stranger.address };
  assert.equal(await check(), false);
  result.meta.postTokenBalances[1] = token(seller.address, '5000');
  result.transaction.message.accountKeys[0].pubkey = stranger.address;
  assert.equal(await check(), false);
});
