// SCREENING x402 store server: 127.0.0.1-only HTTP service, POST /screen (2 CCD).
// Reuses the x402 v2 flow from hub/x402-demo/src/seller.js (Concordium testnet only).
// Enforces: verified.payer authentication, CIS-8004 self-consent (owner or agent_wallet),
// chat_url ownership binding, connect-time SSRF defense, and SQLite anti-double-settlement.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { Transaction } from '@concordium/web-sdk';
import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import {
  ALLOW_LOCAL_AGENT,
  ALLOWED_CHAT_URL,
  FACILITATOR_URL,
  HOST,
  MAX_REQUEST_BYTES,
  NETWORK,
  PAY_TO,
  PORT,
  PRICE_CCD,
  PRICE_MICRO_CCD,
  SCREENING_RECEIPTS,
  SERVICE_NAME,
  SETTLE,
  facilitatorAuth,
} from './config.js';
import {
  createConsentVerifier,
  isTokenAddress,
  validateChatUrl,
  verifyChatUrlOwnership,
} from './consent.js';
import { canonicalJson, runScreening } from './engine.js';

const TX_HASH_RE = /^[a-f0-9]{64}$/;

const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export function openReceipts(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS receipts (
      payment_key TEXT PRIMARY KEY,
      request_key TEXT NOT NULL,
      response TEXT
    );`);
  const find = db.prepare('SELECT request_key, response FROM receipts WHERE payment_key = ?');
  const reserve = db.prepare('INSERT OR IGNORE INTO receipts VALUES (?, ?, NULL)');
  const finish = db.prepare('UPDATE receipts SET response = ? WHERE payment_key = ?');
  return {
    find: (key) => find.get(key),
    reserve: (key, reqKey) => reserve.run(key, reqKey).changes === 1,
    finish: (key, body) => finish.run(JSON.stringify(body), key),
    close: () => db.close(),
  };
}

function extractPaymentKey(payload) {
  const signedTx = payload?.payload?.signedTransaction;
  if (signedTx) {
    const tx = Transaction.signableFromJSON(signedTx);
    return sha256Hex(Transaction.toJSONString(tx));
  }
  return sha256Hex(canonicalJson(payload));
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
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
  receipts = null,
  host = HOST,
  port = PORT,
  settle = SETTLE,
  allowLocalAgent = ALLOW_LOCAL_AGENT,
  allowedChatUrl = ALLOWED_CHAT_URL,
  dnsLookup,
  fetcher,
  timeoutMs,
  timeLimitMs,
  nonceFactory,
  decodeSignature = decodePaymentSignatureHeader,
  encodeRequired = encodePaymentRequiredHeader,
  encodeResponse = encodePaymentResponseHeader,
} = {}) {
  if (settle && !receipts) {
    throw new Error('Persistent SQLite receipts store is required when settle=true');
  }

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

  function sendPaid(res, body) {
    const headers = body.settlement?.settled !== false
      ? { 'PAYMENT-RESPONSE': encodeResponse(body.settlement) }
      : {};
    return send(res, 200, body, headers);
  }

  function handlePreviousReceipt(res, receipt, requestKey) {
    if (receipt.request_key !== requestKey) {
      return send(res, 409, { error: 'payment is bound to another screening request' });
    }
    if (!receipt.response) {
      return send(res, 409, { error: 'settlement pending reconciliation; do not pay again' });
    }
    return sendPaid(res, JSON.parse(receipt.response));
  }

  return createServer({ requestTimeout: 180_000, headersTimeout: 10_000, maxHeaderSize: 16_384 }, async (req, res) => {
    let reserved = false;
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
          pinned_target: Boolean(allowedChatUrl),
        });
      }

      if (req.method !== 'POST' || urlPath !== '/screen') {
        return send(res, 404, { error: 'not found' });
      }

      // 1. Validate request payload and target URL syntax/SSRF before touching payment.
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
        return send(res, 400, { error: 'malformed payment-signature header' });
      }

      const requirements = paymentServer.findMatchingRequirements(
        await paymentServer.buildPaymentRequirements(route),
        payload,
      );
      if (!requirements) return await challenge(res, 'no matching requirements', payload);

      // 3. Check persistent SQLite receipt BEFORE verify/settle to prevent double-settlement.
      let paymentKey;
      try {
        paymentKey = extractPaymentKey(payload);
      } catch {
        return send(res, 400, { error: 'invalid signed transaction in payment-signature' });
      }
      const requestKey = sha256Hex(canonicalJson({ token_address: body.token_address, chat_url: urlCheck.url }));
      const existing = receipts?.find(paymentKey);
      if (existing) return handlePreviousReceipt(res, existing, requestKey);

      // 4. Verify payment with facilitator and trust ONLY verified.payer (never payload.sender).
      const verified = await paymentServer.verifyPayment(payload, requirements);
      if (!verified?.isValid) {
        return await challenge(res, `verify failed: ${verified?.invalidReason ?? 'invalid'}`, payload);
      }
      const payerAccount = verified.payer ?? null;
      if (!payerAccount) {
        return send(res, 403, { error: 'unauthenticated_payer', reason: 'facilitator verification did not return an authenticated payer' });
      }

      // 5. Enforce self-consent: verified.payer MUST match CIS-8004 owner_account or agent_wallet.
      const consent = await verifyConsent(body.token_address, payerAccount);
      if (!consent.ok) {
        return send(res, 403, { error: 'consent_refused', reason: consent.reason });
      }

      // 6. Enforce chat_url ownership (pinned ALLOWED_CHAT_URL or verified CIS-8004 agent_uri origin).
      const urlOwnership = verifyChatUrlOwnership(urlCheck.url, {
        allowedChatUrl,
        agentUri: consent.agentUri ?? null,
      });
      if (!urlOwnership.ok) {
        return send(res, 403, { error: 'chat_url_not_authorized', reason: urlOwnership.reason });
      }

      // 7. Settle payment (only when settle=true) with SQLite reservation before calling facilitator.
      let settlement = { verified: true, settled: false, mode: 'verify-only' };
      if (settle) {
        reserved = receipts.reserve(paymentKey, requestKey);
        if (!reserved) return handlePreviousReceipt(res, receipts.find(paymentKey), requestKey);

        const settled = await paymentServer.settlePayment(payload, requirements);
        if (!settled?.success || !TX_HASH_RE.test(settled.transaction ?? '')) {
          // Never return 402 on indeterminate settlement: instruct caller not to pay again.
          return send(res, 502, {
            error: 'settlement_requires_reconciliation',
            reason: 'settlement status indeterminate; do not pay again',
          });
        }
        settlement = settled;
      }

      // 8. Execute screening (connect-time SSRF lookup enforced inside chat-client).
      const { report, sha256 } = await runScreening({
        tokenAddress: body.token_address,
        ownerAccount: consent.ownerAccount,
        agentWallet: consent.agentWallet ?? null,
        payerAccount: consent.payerAccount ?? payerAccount,
        consentBasis: consent.consentBasis ?? 'x402_payer_equals_cis8004_owner',
        chatUrl: urlCheck.url,
        chatUrlBasis: urlOwnership.basis,
        agentName: consent.agentName,
        fetcher,
        allowLocal: allowLocalAgent,
        dnsLookup,
        timeoutMs,
        timeLimitMs,
        nonceFactory,
      });

      const responseBody = {
        report,
        sha256,
        canonical_sha256_input: 'canonical-json-sorted-keys-utf8',
        settlement,
      };
      if (settle) receipts.finish(paymentKey, responseBody);
      return sendPaid(res, responseBody);
    } catch (err) {
      console.error('screening seller error:', err.message);
      if (reserved) {
        return send(res, 503, {
          error: 'settlement_requires_reconciliation',
          reason: 'settlement requires reconciliation; do not pay again',
        });
      }
      return send(res, 500, { error: 'internal error' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (SETTLE && (!SCREENING_RECEIPTS || SCREENING_RECEIPTS === ':memory:')) {
    throw new Error('Set SCREENING_RECEIPTS to a persistent SQLite file before enabling SETTLE=1.');
  }
  const paymentServer = await createDefaultPaymentServer();
  const receipts = SETTLE ? openReceipts(SCREENING_RECEIPTS) : null;
  const httpServer = createScreeningServer({ paymentServer, receipts });
  httpServer.listen(PORT, HOST, () => {
    console.log(
      `screening seller on http://${HOST}:${PORT}/screen `
      + `(price=${PRICE_CCD} CCD, settle=${SETTLE}, allow_local=${ALLOW_LOCAL_AGENT}, pinned=${Boolean(ALLOWED_CHAT_URL)})`,
    );
  });
}
