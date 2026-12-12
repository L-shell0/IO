import { createHash } from 'node:crypto';
import {
  address, getPublicKeyFromAddress, getTransactionDecoder, isSignature, verifySignature,
} from '@solana/kit';
import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server';
import { ExactSvmScheme } from '@x402/svm/exact/server';

export const SOLANA_DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
export const USDC_DEVNET = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const SOLANA_RPC = 'https://api.devnet.solana.com';
export const SOLANA_FACILITATOR = 'https://x402.org/facilitator';
export const BORROW_PRICE = '5000'; // 0.005 devnet USDC

export function solanaRoute(payTo, amount = BORROW_PRICE) {
  if (!/^[1-9]\d*$/.test(amount) || BigInt(amount) > 1_000_000n) {
    throw new Error('Set a price between 1 and 1000000 base units of devnet USDC.');
  }
  return {
    scheme: 'exact', network: SOLANA_DEVNET, payTo: address(payTo),
    price: { amount, asset: USDC_DEVNET }, maxTimeoutSeconds: 120,
  };
}

export async function createSolanaSeller(route) {
  const facilitator = new HTTPFacilitatorClient({ url: SOLANA_FACILITATOR });
  const server = new x402ResourceServer(facilitator).register(route.network, new ExactSvmScheme());
  await server.initialize();
  return server;
}

export function matchesSolanaPayment(accepted, route) {
  return accepted?.scheme === route.scheme && accepted.network === route.network
    && accepted.payTo === route.payTo && accepted.asset === route.price.asset
    && accepted.amount === route.price.amount;
}

export async function solanaPaymentKey(payload, payer) {
  const encoded = payload?.payload?.transaction;
  if (typeof encoded !== 'string') throw new Error('missing Solana transaction');
  const wire = Buffer.from(encoded, 'base64');
  if (wire.toString('base64') !== encoded) throw new Error('noncanonical transaction encoding');
  const { messageBytes, signatures } = getTransactionDecoder().decode(wire);
  const signature = signatures[payer];
  if (!signature || !await verifySignature(await getPublicKeyFromAddress(payer), signature, messageBytes)) {
    throw new Error('missing or invalid buyer signature');
  }
  return messageKey(messageBytes);
}

function messageKey(messageBytes) {
  return createHash('sha256').update(SOLANA_DEVNET).update(messageBytes).digest('hex');
}

function balanceDelta(meta, owner, mint) {
  const total = balances => balances
    .filter(entry => entry.owner === owner && entry.mint === mint)
    .reduce((sum, entry) => sum + BigInt(entry.uiTokenAmount.amount), 0n);
  return total(meta.postTokenBalances) - total(meta.preTokenBalances);
}

export async function finalizedTransaction(signature, encoding, fetcher = fetch) {
  const response = await fetcher(SOLANA_RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [
      signature, { commitment: 'finalized', encoding, maxSupportedTransactionVersion: 1 },
    ] }),
    signal: AbortSignal.timeout(4_000),
  });
  if (response.status === 429 || response.status >= 500) return null;
  if (!response.ok) throw new Error('Solana RPC unavailable');
  const { result, error } = await response.json();
  if (error) throw new Error('Solana RPC transaction lookup failed');
  return result;
}

export async function finalizedSolanaPayment(signature, route, payer, {
  fetcher = fetch, attempts = 45, delayMs = 1_000, key,
} = {}) {
  if (typeof signature !== 'string' || !isSignature(signature)) return false;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await finalizedTransaction(signature, 'jsonParsed', fetcher);
    if (result) {
      const { meta, transaction } = result;
      const { amount, asset } = route.price;
      if (meta?.err !== null || transaction?.signatures?.[0] !== signature
          || !transaction?.message?.accountKeys?.some(account => account.signer && account.pubkey === payer)
          || balanceDelta(meta, route.payTo, asset) !== BigInt(amount)
          || balanceDelta(meta, payer, asset) !== -BigInt(amount)) return false;
      if (!key) return true;
      const wire = await finalizedTransaction(signature, 'base64', fetcher);
      if (wire) {
        const { messageBytes } = getTransactionDecoder().decode(Buffer.from(wire.transaction[0], 'base64'));
        return messageKey(messageBytes) === key;
      }
    }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return false;
}

export const solanaExplorer = signature => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
