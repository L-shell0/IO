// Generic buyer: POST/GET any x402 endpoint as agent "lilith". Env: BUY_URL, BUY_BODY (JSON, optional), MAX_MICRO (cap, default 1000000, hard max 10000000 = 10 CCD).
import { AccountAddress } from '@concordium/web-sdk';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { BUYER, NETWORK } from './config.js';
import { makeSigner } from './signer-adapter.js';

const url = process.env.BUY_URL;
if (!url || !/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error('BUY_URL must be a local http://127.0.0.1:<port>/ URL');
const cap = String(Math.min(Number(process.env.MAX_MICRO ?? '1000000'), 10000000));
const body = process.env.BUY_BODY;
const init = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body } : { method: 'GET', headers: {} };
const mode = process.env.SIGNER ?? 'ephemeral';
const scheme = new ExactConcordiumScheme({ accountAddress: AccountAddress.fromBase58(BUYER), signer: await makeSigner(mode, BUYER) });
const http = new x402HTTPClient(new x402Client().register(NETWORK, scheme)
  .setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network: NETWORK, asset: process.env.BUY_ASSET ?? 'CCD', maxAmountPerPayment: cap }] }));

const first = await fetch(url, init);
console.log('1.', init.method, url, '->', first.status);
if (first.status !== 402) { console.log(await first.text()); process.exit(1); }
const required = http.getPaymentRequiredResponse(n => first.headers.get(n), await first.json());
const a = required.accepts[0];
console.log('2. challenge:', JSON.stringify({ amount: a.amount, asset: a.asset, payTo: a.payTo, feePayer: a.extra?.feePayer }));
const payload = await http.createPaymentPayload(required);
console.log('3. signed (signer:', mode + ')');
const second = await fetch(url, { ...init, headers: { ...init.headers, ...http.encodePaymentSignatureHeader(payload) } });
console.log('4. retry ->', second.status);
const raw = await second.text();
let shown = raw;
try { // keep the proof visible: shorten only long text fields, never the settlement or the digest
  const j = JSON.parse(raw);
  if (typeof j.text === 'string' && j.text.length > 300) j.text = j.text.slice(0, 300) + ` … [${j.text.length} chars]`;
  shown = JSON.stringify(j, null, 1);
} catch {}
console.log('5.', shown.slice(0, 6000));
if (second.status !== 200) process.exitCode = 3;
