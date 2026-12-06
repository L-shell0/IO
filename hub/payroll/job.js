// The unsigned payment a human is asked to sign. It carries the claim hash in the memo.
import { AccountAddress } from '@concordium/web-sdk';
import { CborAccountAddress, CborMemo, TokenAmount, TokenId, createTokenUpdatePayload } from '@concordium/web-sdk/plt';
import { ASSETS, TESTNET_GENESIS_PREFIX } from '../src/constants.js';

export const memoFor = (claim) => CborMemo.fromString(`claim:${claim.claimHash}`);

export function buildJob(claim, treasury) {
  const spec = ASSETS[claim.asset];
  const job = {
    claimId: claim.id, genesis: TESTNET_GENESIS_PREFIX, sender: treasury, recipient: claim.account,
    asset: claim.asset, decimals: spec.decimals, amount: claim.amount, memoText: `claim:${claim.claimHash}`,
  };
  if (spec.token === null) {
    // AccountTransactionType.TransferWithMemo
    return { ...job, type: 22, memoHex: memoFor(claim).toString() };
  }
  const payload = createTokenUpdatePayload(TokenId.fromString(spec.token), {
    transfer: {
      amount: TokenAmount.create(BigInt(claim.amount), spec.decimals),
      recipient: CborAccountAddress.fromAccountAddress(AccountAddress.fromBase58(claim.account)),
      memo: memoFor(claim),
    },
  });
  // AccountTransactionType.TokenUpdate
  return { ...job, type: 27, tokenId: spec.token, operationsHex: payload.operations.toJSON() };
}
