import assert from 'node:assert/strict';
import test from 'node:test';
import { TransactionEventTag, TransactionHash } from '@concordium/web-sdk';
import { Cbor, CborMemo, TokenId } from '@concordium/web-sdk/plt';
import { lookupMemos, transferMemos } from '../agent-payments/memos.js';

const hash = 'a'.repeat(64);
const ccdSummary = memo => ({ memo: { tag: TransactionEventTag.TransferMemo, memo } });

test('reads short CBOR and plain UTF-8 CCD memos, and preserves undecodable bytes', () => {
  const hex = Cbor.toHexString(Cbor.encode('K'));
  assert.deepEqual(transferMemos(ccdSummary(hex)), [{ asset: 'CCD', hex, encoding: 'cbor', value: 'K' }]);
  const rawText = Buffer.from('Pago de prueba').toString('hex');
  assert.deepEqual(transferMemos(ccdSummary(rawText)),
    [{ asset: 'CCD', hex: rawText, encoding: 'utf-8', value: 'Pago de prueba' }]);
  assert.deepEqual(transferMemos(ccdSummary('ff')), [{ asset: 'CCD', hex: 'ff', encoding: 'raw' }]);
});

test('reads the optional EUDemo memo from its transfer event', () => {
  const tokenId = TokenId.fromString('EUDemo');
  const memo = CborMemo.fromString('prueba');
  const event = { tag: TransactionEventTag.TokenTransfer, tokenId };
  assert.deepEqual(transferMemos({ events: [event, { ...event, memo }] }), [
    { asset: 'EUDemo', hex: Buffer.from(memo.content).toString('hex'),
      encoding: 'cbor', value: 'prueba' },
  ]);
});

test('lookup reports finality and absence without exposing memos from unfinalized transactions', async () => {
  const node = { async getBlockItemStatus(query) {
    assert.equal(TransactionHash.toHexString(query), hash);
    return { status: 'finalized', outcome: { summary: {} } };
  } };
  assert.deepEqual(await lookupMemos(node, hash), { hash, status: 'finalized', memos: [] });
  node.getBlockItemStatus = async () => ({ status: 'committed', outcomes: [{ summary: ccdSummary('614b') }] });
  assert.deepEqual(await lookupMemos(node, hash), { hash, status: 'committed' });
  node.getBlockItemStatus = async () => { throw Object.assign(new Error('missing'), { code: 5 }); };
  assert.deepEqual(await lookupMemos(node, hash), { hash, status: 'not_found' });
  await assert.rejects(lookupMemos(node, 'bad'), /Hash de transacción inválido/);
});
