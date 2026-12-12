import { AccountAddress, createSeller, paymentCodec } from '../../x402-demo/src/seller.js';
import { HOST } from '../../x402-demo/src/config.js';
import { createLibrary, openReceipts } from './service.js';
import { createSolanaSeller, finalizedSolanaPayment, matchesSolanaPayment, solanaPaymentKey, solanaRoute }
  from '../../x402-demo/src/solana.js';

const settle = process.env.SETTLE === '1';
const chain = process.env.LIBRARY_CHAIN ?? 'concordium';
if (!['concordium', 'solana'].includes(chain)) throw new Error('LIBRARY_CHAIN must be concordium or solana.');
const port = Number(process.env.PORT ?? 4023);
const endpoint = `http://${HOST}:${port}/borrow`;
const receiptPath = process.env.LIBRARY_RECEIPTS;
if (settle && (!receiptPath || receiptPath === ':memory:')) {
  throw new Error('Set LIBRARY_RECEIPTS to a persistent SQLite file before enabling settlement.');
}

async function paymentOptions() {
  if (chain === 'concordium') {
    const payTo = AccountAddress.toBase58(AccountAddress.fromBase58(
      process.env.LIBRARY_PAY_TO ?? '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31'));
    const amount = process.env.PRICE_MICRO ?? '10000000';
    if (!/^[1-9]\d*$/.test(amount)) throw new Error('PRICE_MICRO must be a positive integer of micro-CCD.');
    return createSeller(payTo, { amount, asset: 'CCD' });
  }

  const route = solanaRoute(process.env.SOLANA_PAY_TO, process.env.SOLANA_PRICE_BASE_UNITS);
  const payer = solanaRoute(process.env.SOLANA_BUYER).payTo;
  if (payer === route.payTo) throw new Error('Configure separate Solana buyer and seller wallets.');
  const server = await createSolanaSeller(route);
  const payment = {
    payer,
    matches: accepted => matchesSolanaPayment(accepted, route),
    key: payload => solanaPaymentKey(payload, payer),
    async reconcile(signature, key, attempts) {
      if (!await finalizedSolanaPayment(signature, route, payer, { key, attempts })) return null;
      return { success: true, payer, network: route.network, transaction: signature };
    },
  };
  return { server, route, payment };
}

const options = await paymentOptions();
const receipts = settle ? openReceipts(receiptPath) : null;
createLibrary({
  ...options, codec: paymentCodec, settle, receipts,
  resource: { url: endpoint, description: "Lilith's Library: one chapter", mimeType: 'application/json' },
}).listen(port, HOST, () => console.log(`Lilith's Library listening on http://${HOST}:${port}/borrow (${chain}, settle=${settle})`));
