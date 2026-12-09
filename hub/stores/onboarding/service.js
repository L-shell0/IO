import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { AccountAddress, Transaction } from '../../x402-demo/src/seller.js';
import { buildProfile, sha256 } from './profile.js';

const LIMIT = 4096;
const TOKEN = /^[1-9A-HJ-NP-Za-km-z]{8,60}$/;
const HASH = /^[a-f0-9]{64}$/;

export function openReceipts(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS receipts (
      payment_key TEXT PRIMARY KEY, request_key TEXT NOT NULL, response TEXT
    );`);
  const find = db.prepare('SELECT request_key, response FROM receipts WHERE payment_key = ?');
  const reserve = db.prepare('INSERT OR IGNORE INTO receipts VALUES (?, ?, NULL)');
  const finish = db.prepare('UPDATE receipts SET response = ? WHERE payment_key = ?');
  return {
    find: key => find.get(key),
    reserve: (key, input) => reserve.run(key, input).changes === 1,
    finish: (key, response) => finish.run(JSON.stringify(response), key),
    close: () => db.close(),
  };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readInput(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return;
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMIT) {
      // Drain the body so the server can send the error without buffering it.
      req.resume();
      return;
    }
    chunks.push(chunk);
  }
  try {
    const { wallet, token } = JSON.parse(Buffer.concat(chunks));
    if (typeof wallet === 'string' && typeof token === "string" && TOKEN.test(token)
        && AccountAddress.toBase58(AccountAddress.fromBase58(wallet)) === wallet) return { wallet, token };
  } catch {
    return;
  }
}

export function createOnboarding({ server, route, resource, codec, profileOptions, receipts, settle }) {
  function paid(res, body) {
    return send(res, 200, body, { 'PAYMENT-RESPONSE': codec.encodePaymentResponseHeader(body.settlement) });
  }

  function previous(res, receipt, requestKey) {
    if (receipt.request_key !== requestKey) return send(res, 409, { error: 'payment is bound to another request' });
    if (!receipt.response) return send(res, 409, { error: 'settlement pending reconciliation; do not pay again' });
    return paid(res, JSON.parse(receipt.response));
  }

  return createServer({ requestTimeout: 20_000, headersTimeout: 10_000, maxHeaderSize: 16_384 }, async (req, res) => {
    if (req.url !== '/onboard') return send(res, 404, { error: 'not found' });
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
    let reserved = false;
    try {
      const input = await readInput(req);
      if (!input) return send(res, 400, { error: 'expected JSON with a Base58 wallet and CIS-8004 token address' });
      const requirements = await server.buildPaymentRequirements(route);
      const challenge = async (reason, payload) => {
        const required = await server.createPaymentRequiredResponse(requirements, resource, reason, undefined, undefined, payload);
        return send(res, 402, required, { 'PAYMENT-REQUIRED': codec.encodePaymentRequiredHeader(required) });
      };
      const header = req.headers['payment-signature'];
      if (!header) return await challenge('payment required');
      let payload;
      try {
        payload = codec.decodePaymentSignatureHeader(header);
      } catch {
        return send(res, 400, { error: 'invalid PAYMENT-SIGNATURE' });
      }
      if (payload?.x402Version !== 2 || payload.resource?.url !== resource.url) {
        return await challenge('payment must target this x402 v2 resource');
      }
      const accepted = server.findMatchingRequirements(requirements, payload);
      if (!accepted) return await challenge('no matching payment', payload);
      let paymentKey;
      try {
        const transaction = Transaction.signableFromJSON(payload.payload.signedTransaction);
        paymentKey = sha256(Transaction.toJSONString(transaction));
      } catch {
        return send(res, 400, { error: 'invalid signed transaction' });
      }
      const requestKey = sha256(JSON.stringify(input));
      const receipt = receipts?.find(paymentKey);
      if (receipt) return previous(res, receipt, requestKey);

      const verified = await server.verifyPayment(payload, accepted);
      if (!verified.isValid) return await challenge('payment verification failed', payload);
      if (verified.payer !== input.wallet) return send(res, 403, { error: 'payment signer must match the requested wallet' });
      if (!settle) return send(res, 200, { verified: true, settled: false });

      // Diagnose before charging so a verifier outage incurs no payment.
      const result = await buildProfile(input, profileOptions);
      reserved = receipts.reserve(paymentKey, requestKey);
      if (!reserved) return previous(res, receipts.find(paymentKey), requestKey);
      const settlement = await server.settlePayment(payload, accepted);
      if (!settlement.success || settlement.payer !== input.wallet || settlement.network !== route.network
          || !HASH.test(settlement.transaction)) {
        return send(res, 502, { error: 'settlement requires reconciliation; do not pay again' });
      }
      const body = { result, sha256: sha256(JSON.stringify(result)), settlement };
      receipts.finish(paymentKey, body);
      return paid(res, body);
    } catch {
      return send(res, 503, { error: reserved ? 'settlement requires reconciliation; do not pay again' : 'onboarding temporarily unavailable' });
    }
  });
}
