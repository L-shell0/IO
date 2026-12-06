// Reads one transaction from testnet and compares it with the claim it is supposed to pay.
import { AccountAddress, TransactionEventTag, TransactionHash, TransactionKindString, TransactionStatusEnum, TransactionSummaryType, isRejectTransaction } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { assertTestnetGenesis } from '../src/chain.js';
import { ASSETS } from '../src/constants.js';
import { memoFor } from './job.js';

const base58 = (address) => (address ? AccountAddress.toBase58(address) : undefined);

// Turns a finalized block item into { success, sender, transfers, other }.
export function readSummary(summary) {
  if (summary.type !== TransactionSummaryType.AccountTransaction) return { success: false, transfers: [], other: 0 };
  if (isRejectTransaction(summary)) return { success: false, transfers: [], other: 0 };
  const sender = base58(summary.sender);
  const kind = summary.transactionType;
  if (kind === TransactionKindString.Transfer || kind === TransactionKindString.TransferWithMemo) {
    const { to, amount } = summary.transfer;
    return { success: true, sender, other: 0, transfers: [{ asset: 'CCD', from: sender, to: base58(to), amount: amount.microCcdAmount.toString(), decimals: 6, memoHex: summary.memo?.memo }] };
  }
  if (kind === TransactionKindString.TokenUpdate) {
    const moves = summary.events.filter((e) => e?.tag === TransactionEventTag.TokenTransfer);
    return {
      success: true, sender, other: summary.events.length - moves.length,
      transfers: moves.map((e) => ({
        asset: Object.keys(ASSETS).find((name) => ASSETS[name].token === e.tokenId.value) ?? `token ${e.tokenId.value}`,
        from: base58(e.from?.address), to: base58(e.to?.address), amount: e.amount.value.toString(), decimals: e.amount.decimals,
        memoHex: e.memo?.toString(),
      })),
    };
  }
  return { success: true, sender, transfers: [], other: 1 };
}

export function matchPayment(claim, treasury, result) {
  if (result.transfers.length !== 1 || result.other) return ['the transaction is not exactly one transfer'];
  const [t] = result.transfers;
  const problems = [];
  if (result.sender !== treasury || t.from !== treasury) problems.push('the sender is not the treasury');
  if (t.to !== claim.account) problems.push('the recipient differs');
  if (t.asset !== claim.asset || t.decimals !== ASSETS[claim.asset].decimals) problems.push('the asset differs');
  if (t.amount !== claim.amount) problems.push('the amount differs');
  if (t.memoHex?.toLowerCase() !== memoFor(claim).toString()) problems.push('the memo does not carry this claim hash');
  return problems;
}

export function testnetNode({ host = 'grpc.testnet.concordium.com', port = 20000 } = {}) {
  const client = new ConcordiumGRPCNodeClient(host, port, credentials.createSsl(), { timeout: 15_000 });
  return {
    async assertTestnet() {
      assertTestnetGenesis(String((await client.getConsensusStatus()).genesisBlock));
    },
    async outcome(txHash) {
      let item;
      try {
        item = await client.getBlockItemStatus(TransactionHash.fromHexString(txHash));
      } catch (error) {
        if (error.code === 'NOT_FOUND') return { state: 'not_found' };
        throw error;
      }
      if (item.status !== TransactionStatusEnum.Finalized) return { state: item.status };
      return { state: 'finalized', blockHash: String(item.outcome.blockHash), ...readSummary(item.outcome.summary) };
    },
  };
}
