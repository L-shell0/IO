import { realpath, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createKeyPairSignerFromBytes, isSignature } from '@solana/kit';
import { x402Client } from '@x402/core/client';
import {
  decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader,
} from '@x402/core/http';
import { ExactSvmScheme } from '@x402/svm/exact/client';
import { finalizedTransaction, matchesSolanaPayment, solanaExplorer, solanaRoute } from './solana.js';

async function readBuyer(file) {
  if (!file) throw new Error('Set SOLANA_BUYER_KEYPAIR to an external keypair file.');
  const path = await realpath(file);
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  if (path.startsWith(repoRoot) || ((await stat(path)).mode & 0o077) !== 0) {
    throw new Error('Use a keypair file outside the repo with permissions 0600.');
  }
  try {
    const bytes = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(bytes) || bytes.length !== 64
        || bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error();
    return await createKeyPairSignerFromBytes(Uint8Array.from(bytes));
  } catch {
    throw new Error('Could not load the Solana buyer keypair.');
  }
}

async function main() {
  const port = Number(process.env.PORT ?? 4023);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Library port.');
  const url = `http://127.0.0.1:${port}/borrow`;
  const route = solanaRoute(process.env.SOLANA_PAY_TO, process.env.SOLANA_PRICE_BASE_UNITS);
  const buyerAddress = solanaRoute(process.env.SOLANA_BUYER).payTo;
  const [book = 'art-of-war', chapterNumber = '1'] = process.argv.slice(2);
  const chapter = Number(chapterNumber);
  if (!Number.isSafeInteger(chapter) || chapter < 1) throw new Error('Enter a positive chapter number.');

  const body = JSON.stringify({ book, chapter });
  const post = (payment, recovery, requestBody = body) => fetch(url, {
    method: 'POST', redirect: 'error', body: requestBody, signal: AbortSignal.timeout(120_000),
    headers: { 'content-type': 'application/json', ...(payment && { 'PAYMENT-SIGNATURE': payment }),
      ...(recovery && { 'X-IO-SETTLEMENT': recovery }) },
  });

  const challenge = await post();
  if (challenge.status !== 402) throw new Error(`Expected HTTP 402, got HTTP ${challenge.status}.`);
  const requirement = decodePaymentRequiredHeader(challenge.headers.get('payment-required'));
  const offers = requirement.accepts ?? [];
  if (requirement.x402Version !== 2 || requirement.resource?.url !== url || offers.length !== 1
      || !matchesSolanaPayment(offers[0], route) || offers[0]?.extra?.splits !== undefined) {
    throw new Error('The Library challenge differs from the configured devnet USDC offer.');
  }
  console.log(`HTTP 402 · ${route.price.amount} base units of devnet USDC · ${book} chapter ${chapter}`);
  const recovery = process.env.SOLANA_RECOVER_SIGNATURE;
  let payload;
  if (recovery) {
    if (process.env.SOLANA_PAY === '1' || !isSignature(recovery)) throw new Error('Set a valid recovery signature with signing disabled.');
    const transaction = await finalizedTransaction(recovery, 'base64');
    if (!transaction) throw new Error('Recovery transaction is not available at finalized commitment.');
    payload = { x402Version: 2, resource: requirement.resource, accepted: offers[0],
      payload: { transaction: transaction.transaction[0] } };
  } else {
    if (process.env.SOLANA_PAY !== '1') return;
    const signer = await readBuyer(process.env.SOLANA_BUYER_KEYPAIR);
    if (signer.address !== buyerAddress || signer.address === route.payTo) {
      throw new Error('The keypair must match the configured buyer and differ from the seller.');
    }
    const client = new x402Client().register(route.network, new ExactSvmScheme(signer));
    payload = await client.createPaymentPayload(requirement);
  }
  const encoded = encodePaymentSignatureHeader(payload);
  const paid = await post(encoded, recovery);
  if (paid.status !== 200) {
    const result = await paid.json();
    throw new Error(`Library returned HTTP ${paid.status}: ${result.error ?? 'payment failed'}. Check the receipt before paying again.`);
  }
  const receipt = decodePaymentResponseHeader(paid.headers.get('payment-response'));
  const result = await paid.json();
  if (!receipt.success || receipt.network !== route.network || receipt.payer !== buyerAddress
      || typeof receipt.transaction !== 'string' || !isSignature(receipt.transaction)
      || result.book !== book || result.chapter !== chapter || typeof result.text !== 'string') {
    throw new Error('Library returned an unexpected receipt or chapter.');
  }
  console.log(`HTTP 200 · ${result.title} · sha256 ${result.sha256}`);
  console.log(`Signature: ${receipt.transaction}\n${solanaExplorer(receipt.transaction)}\n\n${result.text}`);
  if (process.env.SOLANA_REPLAY === '1') {
    const response = await post(encoded);
    const cached = await response.json();
    if (response.status !== 200 || cached.settlement?.transaction !== receipt.transaction
        || cached.sha256 !== result.sha256) throw new Error('Replay did not return the original receipt.');
    console.log('Identical retry: HTTP 200 with the same receipt.');
    const otherBook = book === 'flatland' ? 'art-of-war' : 'flatland';
    const reused = await post(encoded, undefined, JSON.stringify({ book: otherBook, chapter: 1 }));
    if (reused.status !== 409) throw new Error('A replay for a different chapter must return HTTP 409.');
    console.log('Cross-chapter replay: rejected with HTTP 409.');
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
