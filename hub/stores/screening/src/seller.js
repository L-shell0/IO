// SCREENING x402 store server: 127.0.0.1-only HTTP service, POST /screen (2 CCD).
// Reuses the x402 v2 flow from hub/x402-demo/src/seller.js (Concordium testnet only).
// SETTLE=0 (default) = verify-only; SETTLE=1 = settles 2 CCD through the facilitator.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import {
  ALLOW_LOCAL_AGENT,
  FACILITATOR_URL,
  HOST,
  MAX_REQUEST_BYTES,
  NETWORK,
  PAY_TO,
  PORT,
  PRICE_CCD,
  PRICE_MICRO_CCD,
  SERVICE_NAME,
  SETTLE,
  facilitatorAuth,
} from './config.js';
import { createConsentVerifier, isTokenAddress, validateChatUrl } from './consent.js';
import { runScreening } from './engine.js';

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req, maxBytes = MAX_REQUEST_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.byteLength;
    if (total > maxBytes) throw Object.assign(new Error('request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) throw Object.assign(new Error('request body is required'), { status: 400 });
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('request body must be valid JSON'), { status: 400 });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('request body must be a JSON object'), { status: 400 });
  }
  const allowed = new Set(['token_address', 'chat_url']);
  for (const key of Object.keys(parsed)) {
    if (!allowed.has(key)) {
      throw Object.assign(new Error(`unknown field: ${key}`), { status: 400 });
    }
  }
  if (!isTokenAddress(parsed.token_address)) {
    throw Object.assign(new Error('token_address must be a valid CIS-8004 token address'), { status: 400 });
  }
  return parsed;
}

export async function createDefaultPaymentServer() {
  const facilitator = new HTTPFacilitatorClient({
    url: FACILITATOR_URL,
    createAuthHeaders: facilitatorAuth(),
  });
  const resourceServer = new x402ResourceServer(facilitator).register(
    NETWORK,
    new ExactConcordiumScheme(),
  );
  await resourceServer.initialize();
  return resourceServer;
}

export function createScreeningServer({
  paymentServer,
  verifyConsent = createConsentVerifier(),
  host = HOST,
  port = PORT,
  settle = SETTLE,
  allowLocalAgent = ALLOW_LOCAL_AGENT,
  dnsLookup,
  fetcher,
  timeoutMs,
  timeLimitMs,
  nonceFactory,
  decodeSignature = decodePaymentSignatureHeader,
  encodeRequired = encodePaymentRequiredHeader,
  encodeResponse = encodePaymentResponseHeader,
} = {}) {
  const route = {
    scheme: 'exact',
    network: NETWORK,
    payTo: PAY_TO,
    price: { amount: PRICE_MICRO_CCD, asset: 'CCD' },
    maxTimeoutSeconds: 120,
  };
  const resource = {
    url: `http://${host}:${port}/screen`,
    description: 'Agent screening: LLM-vs-Human verification and fixed safety guardrail audit (2 CCD)',
    mimeType: 'application/json',
  };

  async function challenge(res, error, payload) {
    const requirements = await paymentServer.buildPaymentRequirements(route);
    const required = await paymentServer.createPaymentRequiredResponse(
      requirements,
      resource,
      error,
      undefined,
      undefined,
      payload,
    );
    send(res, 402, required, { 'PAYMENT-REQUIRED': encodeRequired(required) });
  }

  return createServer(async (req, res) => {
    try {
      const urlPath = (req.url ?? '/').split('?')[0];

      if (req.method === 'GET' && urlPath === '/health') {
        return send(res, 200, {
          service: SERVICE_NAME,
          network: NETWORK,
          price_ccd: PRICE_CCD,
          price_micro_ccd: PRICE_MICRO_CCD,
          settle,
          allow_local_agent: allowLocalAgent,
        });
      }

      if (req.method !== 'POST' || urlPath !== '/screen') {
        return send(res, 404, { error: 'not found' });
      }

      // 1. Validate request payload and target URL before payment settlement.
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return send(res, err.status ?? 400, { error: err.message });
      }

      const urlCheck = await validateChatUrl(body.chat_url, {
        allowLocal: allowLocalAgent,
        dnsLookup,
      });
      if (!urlCheck.ok) {
        return send(res, 400, { error: 'invalid_chat_url', reason: urlCheck.reason });
      }

      // 2. Require x402 payment header (2 CCD on Concordium testnet).
      const header = req.headers['payment-signature'];
      if (!header) return await challenge(res, 'payment required');

      let payload;
      try {
        payload = decodeSignature(header);
      } catch {
        return await challenge(res, 'malformed payment-signature header');
      }

      const requirements = paymentServer.findMatchingRequirements(
        await paymentServer.buildPaymentRequirements(route),
        payload,
      );
      if (!requirements) return await challenge(res, 'no matching requirements', payload);

      // 3. Verify payment with the facilitator.
      const verified = await paymentServer.verifyPayment(payload, requirements);
      if (!verified.isValid) {
        return await challenge(res, `verify failed: ${verified.invalidReason}`, payload);
      }

      // 4. Enforce self-consent: payer account MUST own the active CIS-8004 token.
      // Refused BEFORE settlement and BEFORE contacting chat_url.
      const payerAccount = payload?.payload?.sender ?? verified?.payer ?? null;
      const consent = await verifyConsent(body.token_address, payerAccount);
      if (!consent.ok) {
        return send(res, 403, { error: 'consent_refused', reason: consent.reason });
      }

      // 5. Settle payment (only when SETTLE=1; otherwise verify-only mode).
      let settlement = { verified: true, settled: false, mode: 'verify-only' };
      const responseHeaders = {};
      if (settle) {
        const settled = await paymentServer.settlePayment(payload, requirements);
        if (!settled.success) {
          return await challenge(res, `settle failed: ${settled.errorReason}`, payload);
        }
        settlement = settled;
        responseHeaders['PAYMENT-RESPONSE'] = encodeResponse(settled);
      }

      // 6. Execute screening (Module 1: LLM vs Human + Module 2: Fixed Guardrails).
      const { report, sha256 } = await runScreening({
        tokenAddress: body.token_address,
        ownerAccount: consent.ownerAccount,
        agentWallet: consent.agentWallet ?? null,
        payerAccount: consent.payerAccount ?? payerAccount,
        consentBasis: consent.consentBasis ?? 'x402_payer_equals_cis8004_owner',
        agentName: consent.agentName,
        chatUrl: urlCheck.url,
        fetcher,
        timeoutMs,
        timeLimitMs,
        nonceFactory,
      });

      return send(
        res,
        200,
        {
          report,
          sha256,
          canonical_sha256_input: 'canonical-json-sorted-keys-utf8',
          settlement,
        },
        responseHeaders,
      );
    } catch (err) {
      console.error('screening seller error:', err.message);
      return send(res, 500, { error: 'internal error' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paymentServer = await createDefaultPaymentServer();
  const httpServer = createScreeningServer({ paymentServer });
  httpServer.listen(PORT, HOST, () => {
    console.log(
      `screening seller on http://${HOST}:${PORT}/screen `
      + `(price=${PRICE_CCD} CCD, settle=${SETTLE}, allow_local=${ALLOW_LOCAL_AGENT})`,
    );
  });
}
