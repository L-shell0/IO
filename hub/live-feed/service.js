import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
export const DEFAULT_PAY_TO = '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31';
export const EXPLORER = 'https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=';
export const ITEM_LIMIT = 50;

export const AGENT_NAMES = new Map([
  ['38rVHtMTWqRsm4ew4SQEbsimxsYv2h2HZPkJcwk1XeKhkt7joD', 'Sophie'],
  ['3XHJ3ZWhFThjkTtj7FbTc7rQrtWMGZ7qfAuwqtqyHcnsaZv4hW', 'Medusa'],
  ['3NFGc61uFwSYaqcRzY5jQEzm3GpXph8jNmzRAxdF7fZdf6pvCD', 'Eleven'],
  ['3uaR1TX7iZXuUaeLG5JLg7MnVbDzJtqHGvWZHMu4VVCmf4GdLy', 'Linder'],
  ['3ZNrkiMF6jigLdPRE1wmRfH11aFZwcs4g4rJdypHjjcaN4M9YY', 'Mal'],
  ['4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31', 'Lilith'],
]);

export const nameFor = address => AGENT_NAMES.get(address) ?? null;

// SDK values are class instances (AccountAddress, TransactionHash, CcdAmount);
// JSON-decoded fixtures hold plain strings. Accept both.
const text = v => (v == null ? undefined : typeof v === 'string' ? v : v.address ?? String(v));
function micro(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'string' || typeof v === 'number') return BigInt(v);
  if (v && v.microCcdAmount !== undefined) return BigInt(v.microCcdAmount);
}

/** Return [{hash, from, microCcd}] for successful transfers to `payTo` in one block item summary. */
export function extractPayments(summary, payTo) {
  if (!summary || summary.type !== 'accountTransaction') return [];
  if (summary.transactionType === 'failed') return [];
  const events = [];
  if (summary.transfer) events.push(summary.transfer);
  if (Array.isArray(summary.events)) events.push(...summary.events);
  if (Array.isArray(summary.transfers)) events.push(...summary.transfers);
  const hash = text(summary.hash);
  const from = text(summary.sender);
  if (!hash || !from) return [];
  const out = [];
  for (const ev of events) {
    if (ev?.tag !== 'Transferred' || text(ev.to) !== payTo) continue;
    const amount = micro(ev.amount);
    if (amount === undefined) continue;
    out.push({ hash, from, microCcd: amount.toString() });
  }
  return out;
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS payments (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL UNIQUE, height INTEGER NOT NULL, time TEXT NOT NULL,
      sender TEXT NOT NULL, name TEXT, micro_ccd TEXT NOT NULL, ccd REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS payments_order ON payments (height DESC, seq DESC);
    CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  const insert = db.prepare('INSERT OR IGNORE INTO payments (hash, height, time, sender, name, micro_ccd, ccd) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const getState = db.prepare("SELECT value FROM state WHERE key = 'height'");
  const setState = db.prepare("INSERT INTO state (key, value) VALUES ('height', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const latest = db.prepare('SELECT * FROM payments ORDER BY height DESC, seq DESC LIMIT ?');
  const totals = db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(CAST(micro_ccd AS INTEGER)), 0) AS micro FROM payments');
  return {
    /** Insert a payment; returns true only if it was new. */
    add({ hash, height, time, from, microCcd }) {
      const ccd = Number(BigInt(microCcd)) / 1e6;
      return insert.run(hash, Number(height), time, from, nameFor(from), microCcd, ccd).changes === 1;
    },
    lastHeight() {
      const row = getState.get();
      return row ? Number(row.value) : null;
    },
    setLastHeight: h => { setState.run(String(h)); },
    latest: (n = ITEM_LIMIT) => latest.all(n),
    totals() {
      const { count, micro } = totals.get();
      return { count: Number(count), totalCcd: Number(micro) / 1e6 };
    },
    close: () => db.close(),
  };
}

export function buildFeed(store, { payTo, now = new Date() }) {
  const { count, totalCcd } = store.totals();
  return {
    updatedAt: now.toISOString(),
    payTo,
    network: NETWORK,
    lastHeight: store.lastHeight(),
    count,
    totalCcd,
    items: store.latest(ITEM_LIMIT).map(r => ({
      hash: r.hash, height: r.height, time: r.time, from: r.sender, name: r.name,
      ccd: r.ccd, explorer: EXPLORER + r.hash,
    })),
  };
}

/** Atomic write: temp file in the same directory, then rename over the target. */
export function writeFeed(path, feed) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, JSON.stringify(feed) + '\n');
  renameSync(tmp, path);
}

/**
 * Process one block: store matches and advance the stored height in one go.
 * `events` is an iterable of block item summaries.
 */
export async function processBlock(store, { height, time, events, payTo }) {
  const found = [];
  for await (const summary of events) {
    for (const p of extractPayments(summary, payTo)) {
      if (store.add({ ...p, height, time })) found.push({ ...p, height, time });
    }
  }
  store.setLastHeight(height);
  return found;
}

/**
 * Catch up from the stored height to the last finalized height, sequentially.
 * `chain` = { finalizedHeight(): bigint|number, block(height): {time, events} | null }.
 * Throws on a transient error; the stored height stays at the last completed block,
 * so the caller can retry without gaps or duplicates.
 */
export async function scan(store, chain, { payTo, onMatch = () => {}, stopAfter = Infinity }) {
  const target = Number(await chain.finalizedHeight());
  let height = (store.lastHeight() ?? -1) + 1;
  let processed = 0;
  for (; height <= target && processed < stopAfter; height++, processed++) {
    const block = await chain.block(height);
    const found = await processBlock(store, { height, time: block.time, events: block.events, payTo });
    found.forEach(onMatch);
  }
  return processed;
}
