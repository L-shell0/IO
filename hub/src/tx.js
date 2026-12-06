// Builds and signs a payment offline. The signed transaction stays inside the daemon.
import { AccountAddress, CcdAmount, SequenceNumber, TransactionExpiry, TransactionHash } from '@concordium/web-sdk';
import { CborAccountAddress, TokenAmount, TokenId, createTokenUpdatePayload } from '@concordium/web-sdk/plt';
import { Transaction } from '@concordium/web-sdk/transactions';
import { ASSETS } from './constants.js';

export async function buildAndSign({ wallet, nonce, asset, units, payee, expirySeconds }) {
  const spec = ASSETS[asset];
  const recipient = AccountAddress.fromBase58(payee);
  const unsigned = spec.token === null
    ? Transaction.transfer({ amount: CcdAmount.fromMicroCcd(units), toAddress: recipient })
    : Transaction.tokenUpdate(createTokenUpdatePayload(TokenId.fromString(spec.token), {
      transfer: { amount: TokenAmount.create(units, spec.decimals), recipient: CborAccountAddress.fromAccountAddress(recipient) },
    }));
  const signable = unsigned
    .addMetadata({
      sender: AccountAddress.fromBase58(wallet.address),
      nonce: SequenceNumber.create(nonce),
      expiry: TransactionExpiry.fromEpochSeconds(expirySeconds),
    })
    .addMultiSig(wallet.signer.getSignatureCount())
    .build();
  const transaction = await Transaction.signAndFinalize(signable, wallet.signer);
  const txHash = TransactionHash.toHexString(TransactionHash.fromBuffer(Transaction.getAccountTransactionHash(transaction)));
  return { transaction, txHash };
}
