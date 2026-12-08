// AccountSigner adapters for the buyer.
//   ephemeral : throwaway in-memory key. Dry-run only; the facilitator will reject the signature
//               because the key is not a credential of the on-chain account.
//   staff     : the existing policy signer (agent-payments/staff-signer.py). NOT SUPPORTED, see README.
import { buildBasicAccountSigner } from '@concordium/web-sdk';
import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { AccountAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

// env mode: key comes from PAGO_KEY (64 hex chars), is held in memory only, never printed or written.
async function envSigner(sender) {
  const hex = process.env.PAGO_KEY ?? '';
  if (!/^[a-fA-F0-9]{64}$/.test(hex)) throw new Error('PAGO_KEY must be set to 64 hex characters.');
  const seed = Buffer.from(hex, 'hex');
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der', type: 'pkcs8' });
  const pub = Buffer.from(createPublicKey(priv).export({ format: 'jwk' }).x, 'base64url').toString('hex');
  const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 8000 });
  const info = await node.getAccountInfo(AccountAddress.fromBase58(sender));
  const ok = info.accountThreshold === 1 && Object.values(info.accountCredentials).some(c => {
    const f = c?.value?.contents?.credentialPublicKeys;
    return f?.threshold === 1 && Object.values(f.keys).some(k => k?.schemeId === 'Ed25519' && k.verifyKey.toLowerCase() === pub);
  });
  if (!ok) throw new Error('PAGO_KEY does not match any credential key of the sender account on chain (or the account needs more than one key). Refusing to sign.');
  return buildBasicAccountSigner(hex);
}

export async function makeSigner(mode, sender) {
  if (mode === 'env') return envSigner(sender);
  if (mode === 'ephemeral') return buildBasicAccountSigner(randomBytes(32).toString('hex'));
  if (mode === 'staff') {
    return { getSignatureCount: () => 1n, sign: async () => {
      throw new Error('The existing staff signer only signs digests it rebuilds itself from an approved '
        + 'V0 transfer intent (policy.js/signer-intent.js). It cannot sign the V1 sponsored-transaction '
        + 'digest required by x402. Not worked around on purpose.');
    } };
  }
  throw new Error('SIGNER must be ephemeral, env or staff');
}
