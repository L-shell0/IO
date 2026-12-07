import { TransactionEventTag, TransactionHash } from '@concordium/web-sdk';
import { Cbor, CborMemo } from '@concordium/web-sdk/plt';

function describeMemo(asset, hex, decode) {
  try {
    return { asset, hex, encoding: 'cbor', value: decode() };
  } catch {
    if (asset === 'CCD') {
      try {
        const value = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(hex, 'hex'));
        return { asset, hex, encoding: 'utf-8', value };
      } catch {
        // Preserve non-text bytes losslessly.
      }
    }
    return { asset, hex, encoding: 'raw' };
  }
}

export function transferMemos(summary) {
  const memos = [];
  const ccdMemo = summary.memo;
  if (ccdMemo?.tag === TransactionEventTag.TransferMemo) {
    memos.push(describeMemo('CCD', ccdMemo.memo, () => Cbor.decode(Cbor.fromHexString(ccdMemo.memo))));
  }
  for (const event of summary.events ?? []) {
    if (event.tag === TransactionEventTag.TokenTransfer && event.memo !== undefined) {
      const hex = Buffer.from(event.memo.content).toString('hex');
      memos.push(describeMemo(event.tokenId.toString(), hex, () => CborMemo.parse(event.memo)));
    }
  }
  return memos;
}

export async function lookupMemos(node, hash) {
  if (!/^[a-f0-9]{64}$/i.test(hash)) throw new Error('Hash de transacción inválido.');
  let result;
  try {
    result = await node.getBlockItemStatus(TransactionHash.fromHexString(hash));
  } catch (error) {
    if (error.code !== 5 && error.code !== 'NOT_FOUND') throw error;
    return { hash, status: 'not_found' };
  }
  if (result.status !== 'finalized') return { hash, status: result.status };
  return { hash, status: result.status, memos: transferMemos(result.outcome.summary) };
}
