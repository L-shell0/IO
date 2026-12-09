// Seller: 127.0.0.1-only HTTP service, one paid endpoint GET /quote (1 CCD).
// SETTLE=0 (default) = verify-only: the payment is verified but never settled.
import { createServer } from 'node:http';
export { AccountAddress, CcdAmount, SequenceNumber, Transaction, TransactionExpiry, buildBasicAccountSigner } from '@concordium/web-sdk';
export * as paymentCodec from '@x402/core/http';
import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server';
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import { FACILITATOR_URL, HOST, NETWORK, PAY_TO, PORT, PRICE_MICRO_CCD, facilitatorAuth } from './config.js';

const SETTLE = process.env.SETTLE === '1';
export async function createSeller(payTo, price = { amount: PRICE_MICRO_CCD, asset: 'CCD' }) {
  const facilitator = new HTTPFacilitatorClient({ url: FACILITATOR_URL, createAuthHeaders: facilitatorAuth() });
  const server = new x402ResourceServer(facilitator).register(NETWORK, new ExactConcordiumScheme());
  await server.initialize();
  const route = { scheme: 'exact', network: NETWORK, payTo,
    price, maxTimeoutSeconds: 120 };
  return { server, route };
}

async function main() {
  const { server, route } = await createSeller(PAY_TO,
    { amount: process.env.PRICE_AMOUNT ?? PRICE_MICRO_CCD, asset: process.env.PRICE_ASSET ?? 'CCD' });
  const resource = { url: `http://${HOST}:${PORT}/quote`, description: 'One agent-to-agent quote', mimeType: 'application/json' };

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  async function challenge(res, error, payload) {
    const requirements = await server.buildPaymentRequirements(route);
    const required = await server.createPaymentRequiredResponse(requirements, resource, error, undefined, undefined, payload);
    send(res, 402, required, { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader(required) });
  }

  createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' || req.url !== '/quote') return send(res, 404, { error: 'not found' });
      const header = req.headers['payment-signature'];
      if (!header) return await challenge(res, 'payment required');
      const payload = decodePaymentSignatureHeader(header);
      const requirements = server.findMatchingRequirements(await server.buildPaymentRequirements(route), payload);
      if (!requirements) return await challenge(res, 'no matching requirements', payload);
      const verified = await server.verifyPayment(payload, requirements);
      console.log('verify:', verified.isValid, verified.invalidReason ?? '');
      if (!verified.isValid) return await challenge(res, `verify failed: ${verified.invalidReason}`, payload);
      if (!SETTLE) return send(res, 200, { verified: true, settled: false, note: 'verify-only mode' });
      const settled = await server.settlePayment(payload, requirements);
      console.log('settle:', settled.success, settled.transaction ?? settled.errorReason ?? '');
      if (!settled.success) return await challenge(res, `settle failed: ${settled.errorReason}`, payload);
      send(res, 200, { answer: { pair: 'CCD/EUR', note: 'demo quote, not financial data', ts: new Date().toISOString() },
        settlement: settled }, { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(settled) });
    } catch (error) {
      console.error('seller error:', error.message);
      send(res, 500, { error: 'internal error' });
    }
  }).listen(PORT, HOST, () => console.log(`seller on http://${HOST}:${PORT}/quote (settle=${SETTLE})`));
}

if (import.meta.main) await main();
