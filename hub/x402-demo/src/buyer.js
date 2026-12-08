// Buyer: agent "lilith". GET /quote -> 402 -> build+sign payment -> retry with PAYMENT-SIGNATURE.
import { AccountAddress } from '@concordium/web-sdk';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { BUYER, HOST, NETWORK, PORT } from './config.js';
import { makeSigner } from './signer-adapter.js';

const url = `http://${HOST}:${PORT}/quote`;
const mode = process.env.SIGNER ?? 'ephemeral';
const scheme = new ExactConcordiumScheme({ accountAddress: AccountAddress.fromBase58(BUYER), signer: await makeSigner(mode, BUYER) });
const http = new x402HTTPClient(new x402Client().register(NETWORK, scheme)
  .setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network: NETWORK, asset: 'CCD', maxAmountPerPayment: '1000000' }] }));

const first = await fetch(url);
console.log('1. GET /quote ->', first.status);
if (first.status !== 402) process.exit(1);
const required = http.getPaymentRequiredResponse(n => first.headers.get(n), await first.json());
const accepts = required.accepts[0];
console.log('2. challenge:', JSON.stringify({ scheme: accepts.scheme, network: accepts.network, amount: accepts.amount,
  asset: accepts.asset, payTo: accepts.payTo, feePayer: accepts.extra?.feePayer }));

const payload = await http.createPaymentPayload(required);
console.log('3. payment payload built and signed (signer:', mode + ')');
const second = await fetch(url, { headers: http.encodePaymentSignatureHeader(payload) });
console.log('4. retry ->', second.status);
const body = await second.json();
if (second.status === 200) {
  console.log('5. answer + settlement:', JSON.stringify(body));
} else {
  console.log('5. not paid:', body.error);
  process.exitCode = 3;
}
