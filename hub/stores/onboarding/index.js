import { AccountAddress, createSeller, paymentCodec } from '../../x402-demo/src/seller.js';
import { FACILITATOR_URL, HOST } from '../../x402-demo/src/config.js';
import { createOnboarding, openReceipts } from './service.js';

function serviceUrl(text, loopback = false) {
  const url = new URL(text);
  const local = loopback && url.protocol === 'http:' && url.hostname === HOST;
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('Expected a clean HTTPS URL (HTTP is allowed for the loopback test service).');
  }
  return url;
}

const settle = process.env.SETTLE === '1';
const payTo = AccountAddress.toBase58(AccountAddress.fromBase58(process.env.ONBOARD_PAY_TO ?? ''));
const port = Number(process.env.ONBOARD_PORT ?? 4021);
const endpoint = serviceUrl(process.env.ONBOARD_URL ?? `http://${HOST}:${port}/onboard`, true);
if (endpoint.pathname !== '/onboard') throw new Error('ONBOARD_URL must point to /onboard.');
const fridayUrl = process.env.FRIDAY_URL;
const fridayProtocol = process.env.FRIDAY_PROTOCOL;
const friday = fridayUrl && fridayProtocol
  ? { endpoint: serviceUrl(fridayUrl).href, protocol: fridayProtocol }
  : { endpoint: null, protocol: null, status: 'not configured' };
if (settle && endpoint.protocol === 'https:' && !friday.endpoint) {
  throw new Error('Public onboarding requires FRIDAY_URL and FRIDAY_PROTOCOL.');
}
const receiptPath = process.env.ONBOARD_RECEIPTS;
if (settle && (!receiptPath || receiptPath === ':memory:')) {
  throw new Error('Set ONBOARD_RECEIPTS to a persistent SQLite file before enabling settlement.');
}

const { server, route } = await createSeller(payTo);
const receipts = settle ? openReceipts(receiptPath) : null;
createOnboarding({
  server, route, codec: paymentCodec, settle, receipts,
  resource: { url: endpoint.href, description: 'IO agent onboarding', mimeType: 'application/json' },
  profileOptions: { facilitatorUrl: FACILITATOR_URL, friday },
}).listen(port, HOST, () => console.log(`IO onboarding listening on ${HOST}:${port} (settle=${settle})`));
