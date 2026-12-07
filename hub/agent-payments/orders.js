import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkPrivate } from '../src/fsutil.js';
import { walletId } from './policy.js';

const RESERVATION_MS = 180_000;

export function openOrders(directory, now = Date.now) {
  const file = join(directory, 'orders.sqlite3');
  if (existsSync(file)) checkPrivate(file, 'file');
  const db = new DatabaseSync(file);
  checkPrivate(file, 'file');
  db.exec(`
    PRAGMA busy_timeout = 2000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS payments (
      wallet TEXT NOT NULL,
      order_id TEXT NOT NULL,
      intent TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      nonce TEXT NOT NULL,
      expiry TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'finalized', 'rejected', 'expired')),
      evidence TEXT,
      PRIMARY KEY (wallet, order_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_payment_per_wallet
      ON payments(wallet) WHERE status = 'pending';
    CREATE TABLE IF NOT EXISTS reservations (
      wallet TEXT PRIMARY KEY,
      lease_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);
  const rowByOrder = db.prepare('SELECT * FROM payments WHERE wallet = ? AND order_id = ?');
  const rowByHash = db.prepare('SELECT * FROM payments WHERE hash = ? AND wallet = ?');
  const pending = db.prepare("SELECT hash FROM payments WHERE wallet = ? AND status = 'pending'");
  const insert = db.prepare("INSERT INTO payments VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL)");
  const prune = db.prepare('DELETE FROM reservations WHERE wallet = ? AND expires_at <= ?');
  const held = db.prepare('SELECT lease_id FROM reservations WHERE wallet = ? AND expires_at > ?');
  const reserve = db.prepare('INSERT INTO reservations VALUES (?, ?, ?)');
  const release = db.prepare('DELETE FROM reservations WHERE wallet = ? AND lease_id = ?');
  const settle = db.prepare("UPDATE payments SET status = ?, evidence = ? WHERE hash = ? AND status = 'pending'");
  const byOrder = intent => {
    const row = rowByOrder.get(walletId(intent.sender), intent.order);
    if (row && row.intent !== JSON.stringify(intent)) throw new Error('La orden ya existe con datos distintos.');
    return row;
  };
  function write(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    close: () => db.close(),
    byOrder,
    byHash: (sender, hash) => rowByHash.get(hash, walletId(sender)),
    reserve(intent) {
      return write(() => {
        const wallet = walletId(intent.sender);
        const existing = byOrder(intent);
        if (existing) return { row: existing };
        const active = pending.get(wallet);
        if (active) throw new Error(`Hay un pago abierto para esta cuenta. Consulta --status ${active.hash}.`);
        const time = now();
        prune.run(wallet, time);
        if (held.get(wallet, time)) throw new Error('Hay un pago abierto en preparación para esta cuenta.');
        const lease = { wallet, id: randomUUID() };
        reserve.run(wallet, lease.id, time + RESERVATION_MS);
        return { lease };
      });
    },
    persist(intent, lease, signed) {
      return write(() => {
        const wallet = walletId(intent.sender);
        if (lease.wallet !== wallet || held.get(wallet, now())?.lease_id !== lease.id) {
          throw new Error('Venció la reserva antes del envío.');
        }
        insert.run(wallet, intent.order, JSON.stringify(intent), signed.hash, signed.nonce, signed.expiry);
        release.run(wallet, lease.id);
        return rowByOrder.get(wallet, intent.order);
      });
    },
    release(lease) {
      release.run(lease.wallet, lease.id);
    },
    settle(row, evidence) {
      settle.run(evidence.status, JSON.stringify(evidence), row.hash);
      return rowByHash.get(row.hash, row.wallet);
    },
  };
}
