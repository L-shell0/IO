import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { AccountAddress, CcdAmount, SequenceNumber, Transaction, TransactionExpiry, buildBasicAccountSigner, paymentCodec } from '../../x402-demo/src/seller.js';
import { TESTNET_CHAIN } from '../../src/constants.js';
import { createLibrary, loadBooks, openReceipts, sha256 } from './service.js';

const account = seed => AccountAddress.fromBuffer(Buffer.alloc(32, seed));
const wallet = AccountAddress.toBase58(account(1));
const sponsor = AccountAddress.toBase58(account(2));
const lilith = '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31';
const route = { network: TESTNET_CHAIN, scheme: 'exact', amount: '10000000', asset: 'CCD',
  payTo: lilith, maxTimeoutSeconds: 120, extra: { feePayer: sponsor } };
const resource = { url: 'https://store.example/borrow' };
const settlement = { success: true, payer: wallet, network: TESTNET_CHAIN, transaction: 'b'.repeat(64) };

async function sign(nonce) {
  const signed = await Transaction.sign(Transaction.transfer({
    toAddress: AccountAddress.fromBase58(lilith), amount: CcdAmount.fromMicroCcd(10_000_000n),
  }).addMetadata({ sender: account(1), nonce: SequenceNumber.create(BigInt(nonce)), expiry: TransactionExpiry.fromEpochSeconds(2_000_000_000n) })
    .addSponsor(account(2)).build(), buildBasicAccountSigner('aa'.repeat(32)));
  const transaction = JSON.parse(Transaction.toJSONString(signed));
  return { x402Version: 2, resource, accepted: route, payload: { signedTransaction: transaction } };
}

async function start(t, { settle = true } = {}) {
  const counts = { verify: 0, settle: 0 };
  let settlementUnknown = false;
  const server = {
    buildPaymentRequirements: async () => [route],
    createPaymentRequiredResponse: async (accepts, resource, error) => ({ x402Version: 2, accepts, resource, error }),
    findMatchingRequirements: (requirements, payload) => requirements.find(item => item.amount === payload.accepted.amount),
    verifyPayment: async () => { counts.verify++; return { isValid: true, payer: wallet }; },
    settlePayment: async () => {
      counts.settle++;
      if (settlementUnknown) throw new Error('timeout');
      return settlement;
    },
  };
  const receipts = openReceipts(':memory:');
  const http = createLibrary({ server, route, resource, codec: paymentCodec, settle, receipts });
  http.listen(0, '127.0.0.1');
  t.after(() => { http.close(); receipts.close(); });
  await once(http, 'listening');
  const base = `http://127.0.0.1:${http.address().port}`;
  const post = (input, payment, raw) => fetch(`${base}/borrow`, {
    method: 'POST', body: raw ?? JSON.stringify(input),
    headers: { 'content-type': 'application/json',
      ...(payment && { 'payment-signature': paymentCodec.encodePaymentSignatureHeader(payment) }) },
  });
  return { base, post, counts, failSettlement: () => { settlementUnknown = true; } };
}

test('catalog is free and lists books, licence and chapters', async t => {
  const { base } = await start(t);
  const res = await fetch(`${base}/catalog`);
  assert.equal(res.status, 200);
  const { books } = await res.json();
  assert.ok(books.length >= 3);
  for (const book of books) {
    assert.equal(book.license, 'Public domain (Project Gutenberg)');
    assert.ok(book.title && book.author && book.year && Number.isInteger(book.gutenberg));
    assert.ok(book.chapters.length > 0);
    for (const chapter of book.chapters) {
      assert.ok(Number.isInteger(chapter.number) && chapter.title && chapter.words > 0);
      assert.equal('text' in chapter, false);
    }
  }
  assert.ok(books.some(book => book.id === 'art-of-war' && book.chapters.length === 13));
});

test('every chapter file is markdown with an H1 and a matching word count', () => {
  for (const book of loadBooks().values()) {
    for (const chapter of book.chapters.values()) {
      const [first, , h1] = chapter.text.split('\n');
      assert.match(first, new RegExp(`^words: ${chapter.words} \\| `));
      assert.match(first, /Project Gutenberg #\d+ \(public domain\)/);
      assert.match(h1, /^# /);
      assert.equal(chapter.text.split('\n').slice(4).join(' ').split(/\s+/).filter(Boolean).length, chapter.words);
    }
  }
});

test('unknown book or chapter is 404 before any payment challenge', async t => {
  const { post } = await start(t);
  for (const input of [{ book: 'nope', chapter: 1 }, { book: 'art-of-war', chapter: 99 }, { book: 'art-of-war', chapter: 0 }]) {
    const res = await post(input);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('payment-required'), null);
  }
});

test('validates input strictly', async t => {
  const { base, post } = await start(t);
  assert.equal((await post(null, null, '{not json')).status, 400);
  assert.equal((await post(null, null, 'null')).status, 400);
  for (const input of [{}, { book: 'art-of-war' }, { book: 'art-of-war', chapter: '1' }, { book: 'art-of-war', chapter: 1.5 },
    { book: 1, chapter: 1 }, { chapter: 1 }]) {
    assert.equal((await post(input)).status, 400, JSON.stringify(input));
  }
  assert.equal((await post({ book: 'art-of-war', chapter: 1, pad: 'x'.repeat(2000) })).status, 400);
  const plain = await fetch(`${base}/borrow`, { method: 'POST', body: '{"book":"art-of-war","chapter":1}' });
  assert.equal(plain.status, 400);
  assert.equal((await fetch(`${base}/borrow`)).status, 405);
  assert.equal((await fetch(`${base}/nowhere`)).status, 404);
});

test('borrow without payment is a 402 for 10 CCD to Lilith', async t => {
  const { post } = await start(t);
  const res = await post({ book: 'art-of-war', chapter: 1 });
  assert.equal(res.status, 402);
  assert.ok(res.headers.get('payment-required'));
  const { accepts } = await res.json();
  assert.equal(accepts[0].amount, '10000000');
  assert.equal(accepts[0].payTo, lilith);
  assert.equal(accepts[0].asset, 'CCD');
});

test('verify-only mode verifies but delivers and settles nothing', async t => {
  const { post, counts } = await start(t, { settle: false });
  const res = await post({ book: 'flatland', chapter: 1 }, await sign(1));
  assert.deepEqual(await res.json(), { verified: true, settled: false });
  assert.equal(counts.settle, 0);
});

test('one payment buys exactly one chapter; replay is not settled twice', async t => {
  const { post, counts, failSettlement } = await start(t);
  const payload = await sign(1);
  const input = { book: 'art-of-war', chapter: 2 };
  const paid = await post(input, payload);
  assert.equal(paid.status, 200);
  assert.ok(paid.headers.get('payment-response'));
  const body = await paid.json();
  assert.equal(body.book, 'art-of-war');
  assert.equal(body.chapter, 2);
  assert.equal(body.format, 'markdown');
  assert.equal(body.title, 'Waging War');
  assert.match(body.text, /^words: \d+ \| .*\n\n# Chapter 2\. Waging War\n/);
  assert.equal(body.sha256, sha256(body.text));
  assert.equal(body.settlement.transaction, settlement.transaction);
  assert.equal(counts.settle, 1);

  // The same payment cannot fetch another chapter, and replaying the same chapter settles nothing new.
  assert.equal((await post({ book: 'art-of-war', chapter: 3 }, payload)).status, 409);
  assert.equal((await post({ book: 'flatland', chapter: 2 }, payload)).status, 409);
  assert.deepEqual(await (await post(input, payload)).json(), body);
  const reordered = Object.fromEntries(Object.entries(payload.payload.signedTransaction).reverse());
  assert.deepEqual(await (await post(input, { ...payload, payload: { signedTransaction: reordered } })).json(), body);
  assert.equal(counts.settle, 1);

  // A settlement that times out leaves a pending receipt: never charge again.
  failSettlement();
  const next = await sign(2);
  assert.equal((await post(input, next)).status, 503);
  assert.equal((await post(input, next)).status, 409);
  assert.equal((await post({ book: 'flatland', chapter: 1 }, next)).status, 409);
  assert.equal(counts.settle, 2);
});
