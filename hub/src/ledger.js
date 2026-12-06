// Append-only JSONL ledger. Each entry commits to the previous one by SHA-256, and a small head
// file remembers the last entry so that cutting lines off the end is noticed.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { checkPrivate, readPrivate, writeAtomic } from './fsutil.js';

const ZERO = '0'.repeat(64);

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const digest = ({ seq, ts, prev, event, data }) =>
  createHash('sha256').update(canonical({ seq, ts, prev, event, data })).digest('hex');

export function verifyLedger(dir) {
  const path = join(dir, 'ledger.jsonl');
  const headPath = join(dir, 'ledger.head');
  const entries = [];
  const fail = (error) => ({ ok: false, error, entries, head: entries.at(-1)?.hash ?? ZERO });
  let text = '';
  let head = null;
  try {
    if (existsSync(path)) text = readPrivate(path, 200_000_000);
    if (existsSync(headPath)) head = JSON.parse(readPrivate(headPath));
  } catch (error) {
    return fail(error instanceof SyntaxError ? 'head file is not valid JSON' : error.message);
  }
  if (text && !text.endsWith('\n')) return fail('last line is incomplete');
  let prev = ZERO;
  for (const [index, line] of text.split('\n').slice(0, -1).entries()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return fail(`line ${index + 1}: not valid JSON`);
    }
    if (!entry || canonical(entry) !== line) return fail(`line ${index + 1}: not in canonical form`);
    if (Object.keys(entry).sort().join() !== 'data,event,hash,prev,seq,ts') return fail(`line ${index + 1}: unexpected fields`);
    if (entry.seq !== index + 1) return fail(`line ${index + 1}: sequence broken`);
    if (entry.prev !== prev) return fail(`line ${index + 1}: chain broken`);
    if (entry.hash !== digest(entry)) return fail(`line ${index + 1}: content does not match its hash`);
    prev = entry.hash;
    entries.push(entry);
  }
  if (!head && entries.length > 1) return fail('head file is missing');
  if (head) {
    // The head may be one entry behind after a crash between the two writes, never ahead.
    const at = entries[head.seq - 1];
    if (!at || at.hash !== head.hash || entries.length - head.seq > 1) return fail('ledger does not match the head file (truncated or rewritten)');
  }
  return { ok: true, entries, head: prev };
}

export class Ledger {
  constructor(dir, now = () => new Date()) {
    const result = verifyLedger(dir);
    if (!result.ok) throw new Error(`ledger verification failed: ${result.error}`);
    this.entries = result.entries;
    this.head = result.head;
    this.now = now;
    this.headPath = join(dir, 'ledger.head');
    this.path = join(dir, 'ledger.jsonl');
    this.handle = openSync(this.path, 'a', 0o600);
    checkPrivate(this.path, 'file');
    this.broken = false;
  }

  append(event, data) {
    if (this.broken) throw new Error('ledger is not writable; restart the daemon after checking it');
    const entry = { seq: this.entries.length + 1, ts: this.now().toISOString(), prev: this.head, event, data };
    entry.hash = digest(entry);
    try {
      const line = Buffer.from(`${canonical(entry)}\n`);
      if (writeSync(this.handle, line) !== line.length) throw new Error('short write');
      fsyncSync(this.handle);
      writeAtomic(this.headPath, JSON.stringify({ seq: entry.seq, hash: entry.hash }));
    } catch (error) {
      this.broken = true;
      throw error;
    }
    this.entries.push(entry);
    this.head = entry.hash;
    return entry;
  }

  close() {
    closeSync(this.handle);
  }
}
