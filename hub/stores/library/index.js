import { AccountAddress, createSeller, paymentCodec } from '../../x402-demo/src/seller.js';
import { HOST } from '../../x402-demo/src/config.js';
import { createLibrary, openReceipts } from './service.js';

const settle = process.env.SETTLE === '1';
const payTo = AccountAddress.toBase58(AccountAddress.fromBase58(
  process.env.LIBRARY_PAY_TO ?? '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31')); // default: lilith (testnet)
const port = Number(process.env.PORT ?? 4023);
const price = process.env.PRICE_MICRO ?? '10000000'; // 10 CCD per chapter
if (!/^[1-9]\d*$/.test(price)) throw new Error('PRICE_MICRO must be a positive integer of micro-CCD.');
const endpoint = `http://${HOST}:${port}/borrow`;
const receiptPath = process.env.LIBRARY_RECEIPTS;
if (settle && (!receiptPath || receiptPath === ':memory:')) {
  throw new Error('Set LIBRARY_RECEIPTS to a persistent SQLite file before enabling settlement.');
}

const { server, route } = await createSeller(payTo, { amount: price, asset: 'CCD' });
const receipts = settle ? openReceipts(receiptPath) : null;
createLibrary({
  server, route, codec: paymentCodec, settle, receipts,
  resource: { url: endpoint, description: "Lilith's Library: one chapter", mimeType: 'application/json' },
}).listen(port, HOST, () => console.log(`Lilith's Library listening on ${HOST}:${port} (settle=${settle})`));
