import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { AccountAddress } from '@concordium/web-sdk';
import { DEFAULT_PAY_TO, buildFeed, nameFor, openStore, scan, writeFeed } from './service.js';

const env = process.env;
const payTo = AccountAddress.toBase58(AccountAddress.fromBase58(env.LIVE_PAY_TO ?? DEFAULT_PAY_TO));
const dbPath = env.LIVE_DB;
const outPath = env.LIVE_OUT;
const interval = Number(env.LIVE_INTERVAL_MS ?? 4000);
const host = env.LIVE_GRPC_HOST ?? 'grpc.testnet.concordium.com';
const port = Number(env.LIVE_GRPC_PORT ?? 20000);
const stopAfter = env.LIVE_STOP_AFTER ? Number(env.LIVE_STOP_AFTER) : Infinity; // test aid
if (!dbPath || !outPath) throw new Error('Set LIVE_DB (sqlite path) and LIVE_OUT (json path).');

const log = msg => console.log(`${new Date().toISOString()} ${msg}`);
const client = new ConcordiumGRPCNodeClient(host, port, credentials.createSsl(), { timeout: 8000 });
const store = openStore(dbPath);

const chain = {
  finalizedHeight: async () => (await client.getConsensusStatus()).lastFinalizedBlockHeight,
  async block(height) {
    const hashes = await client.getBlocksAtHeight(BigInt(height));
    if (hashes.length !== 1) throw new Error(`expected one finalized block at height ${height}, got ${hashes.length}`);
    const info = await client.getBlockInfo(hashes[0]);
    // Buffer the stream so a mid-stream failure cannot leave a half-processed block.
    const events = [];
    for await (const summary of client.getBlockTransactionEvents(hashes[0])) events.push(summary);
    return { time: info.blockSlotTime.toISOString(), events };
  },
};

if (store.lastHeight() === null) {
  const start = env.LIVE_START_HEIGHT;
  if (!start) throw new Error('Set LIVE_START_HEIGHT (a block height or "latest") on first run.');
  const first = start === 'latest' ? Number(await chain.finalizedHeight()) : Number(start);
  if (!Number.isInteger(first) || first < 0) throw new Error(`Invalid LIVE_START_HEIGHT: ${start}`);
  store.setLastHeight(first - 1);
}

const onMatch = p => log(`payment ${p.hash} block ${p.height} from ${nameFor(p.from) ?? p.from} ${Number(BigInt(p.microCcd)) / 1e6} CCD`);
let lastBeat = 0;
let delay = interval;
let total = 0;
for (;;) {
  try {
    total += await scan(store, chain, { payTo, onMatch, stopAfter: Math.min(200, stopAfter - total) });
    writeFeed(outPath, buildFeed(store, { payTo }));
    delay = interval;
  } catch (err) {
    delay = Math.min(delay * 2, 60_000);
    log(`error: ${err?.message ?? err}; retrying in ${delay}ms`);
  }
  if (total >= stopAfter) break;
  if (Date.now() - lastBeat >= 60_000) {
    lastBeat = Date.now();
    log(`heartbeat lastHeight=${store.lastHeight()} count=${store.totals().count}`);
  }
  await new Promise(r => setTimeout(r, delay));
}
store.close();
