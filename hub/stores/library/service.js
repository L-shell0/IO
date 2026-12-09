import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transaction } from '../../x402-demo/src/seller.js';
import { sha256 } from '../onboarding/profile.js';
import { openReceipts } from '../onboarding/service.js';

export { openReceipts, sha256 };

const LIMIT = 1024;
const HASH = /^[a-f0-9]{64}$/;
const BOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'books');

export function loadBooks(dir = BOOKS_DIR) {
  const books = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  return new Map(books.map(book => [book.id, { ...book, chapters: new Map(book.chapters.map(chapter => [chapter.number, {
    ...chapter, text: readFileSync(join(dir, chapter.file), 'utf8'),
  }])) }]));
}

export function catalogOf(books) {
  return { books: [...books.values()].map(({ id, title, author, year, license, gutenberg, chapters }) => ({
    id, title, author, year, license, gutenberg,
    chapters: [...chapters.values()].map(({ number, title, words }) => ({ number, title, words })),
  })) };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

// Returns { input } when the body is valid, { status, error } otherwise.
async function readInput(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return { status: 400, error: 'expected application/json' };
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMIT) {
      req.resume();
      return { status: 400, error: 'request body too large' };
    }
    chunks.push(chunk);
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks));
  } catch {
    return { status: 400, error: 'invalid JSON' };
  }
  const { book, chapter } = parsed ?? {};
  if (typeof book !== 'string' || !Number.isSafeInteger(chapter)) return { status: 400, error: 'expected JSON {"book":"<id>","chapter":<number>}' };
  return { input: { book, chapter } };
}

export function createLibrary({ server, route, resource, codec, receipts, settle, books = loadBooks() }) {
  function paid(res, body) {
    return send(res, 200, body, { 'PAYMENT-RESPONSE': codec.encodePaymentResponseHeader(body.settlement) });
  }

  function previous(res, receipt, requestKey) {
    if (receipt.request_key !== requestKey) return send(res, 409, { error: 'payment is bound to another chapter' });
    if (!receipt.response) return send(res, 409, { error: 'settlement pending reconciliation; do not pay again' });
    return paid(res, JSON.parse(receipt.response));
  }

  return createServer({ requestTimeout: 20_000, headersTimeout: 10_000, maxHeaderSize: 16_384 }, async (req, res) => {
    if (req.url === '/catalog') {
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' }, { allow: 'GET' });
      return send(res, 200, catalogOf(books));
    }
    if (req.url !== '/borrow') return send(res, 404, { error: 'not found' });
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
    let reserved = false;
    try {
      const { input, status, error } = await readInput(req);
      if (!input) return send(res, status, { error });
      const chapter = books.get(input.book)?.chapters.get(input.chapter);
      if (!chapter) return send(res, 404, { error: 'unknown book or chapter; see GET /catalog' });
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
      // One payment buys one chapter: the receipt binds the payment to the first chapter requested with it.
      const requestKey = sha256(JSON.stringify(input));
      const receipt = receipts?.find(paymentKey);
      if (receipt) return previous(res, receipt, requestKey);

      const verified = await server.verifyPayment(payload, accepted);
      if (!verified.isValid) return await challenge('payment verification failed', payload);
      if (!settle) return send(res, 200, { verified: true, settled: false });

      reserved = receipts.reserve(paymentKey, requestKey);
      if (!reserved) return previous(res, receipts.find(paymentKey), requestKey);
      const settlement = await server.settlePayment(payload, accepted);
      if (!settlement.success || settlement.payer !== verified.payer || settlement.network !== route.network
          || !HASH.test(settlement.transaction)) {
        return send(res, 502, { error: 'settlement requires reconciliation; do not pay again' });
      }
      const body = { book: input.book, chapter: input.chapter, title: chapter.title, format: 'markdown',
        text: chapter.text, sha256: sha256(chapter.text), settlement };
      receipts.finish(paymentKey, body);
      return paid(res, body);
    } catch {
      return send(res, 503, { error: reserved ? 'settlement requires reconciliation; do not pay again' : 'library temporarily unavailable' });
    }
  });
}
