import { AccountAddress, createSeller, paymentCodec } from '../../x402-demo/src/seller.js';
import { FACILITATOR_URL, HOST } from '../../x402-demo/src/config.js';
import { createOnboarding, openReceipts } from './service.js';

const settle = process.env.SETTLE === '1';
const payTo = AccountAddress.toBase58(AccountAddress.fromBase58(process.env.ONBOARD_PAY_TO ?? ''));
const port = Number(process.env.ONBOARD_PORT ?? 4021);
const endpoint = `http://${HOST}:${port}/onboard`;
const receiptPath = process.env.ONBOARD_RECEIPTS;
if (settle && (!receiptPath || receiptPath === ':memory:')) {
  throw new Error('Set ONBOARD_RECEIPTS to a persistent SQLite file before enabling settlement.');
}

const { server, route } = await createSeller(payTo);
const receipts = settle ? openReceipts(receiptPath) : null;
createOnboarding({
  server, route, codec: paymentCodec, settle, receipts,
  resource: { url: endpoint, description: 'IO agent onboarding', mimeType: 'application/json' },
  profileOptions: { facilitatorUrl: FACILITATOR_URL },
}).listen(port, HOST, () => console.log(`IO onboarding listening on ${HOST}:${port} (settle=${settle})`));
