// Completion claims: filing, rules, human decision and settlement. No keys exist anywhere here; money
// moves only when a human signs in Browser Wallet. State is rebuilt from a hash-chained ledger.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { badgeChecker } from '../src/badge.js';
import { ALIAS_RE, ASSETS } from '../src/constants.js';
import { Ledger, canonical } from '../src/ledger.js';
import { isAccountAddress, isTokenAddress } from '../src/settings.js';
import { parseUnits } from '../src/units.js';
import { matchPayment, testnetNode } from './confirm.js';
import { buildJob } from './job.js';

export const defaultPaths = () => ({
  dir: process.env.PAYROLL_DATA ?? fileURLToPath(new URL('./data', import.meta.url)),
  registryPath: process.env.PAYROLL_REGISTRY ?? fileURLToPath(new URL('./registry.json', import.meta.url)),
});

// These use up the daily cap and keep their evidence from being claimed again.
const LIVE = new Set(['pending', 'approved', 'signing', 'submitted', 'mismatch', 'paid']);
const TITLE_MAX = 120;
const EVIDENCE_MAX = 50_000_000;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const printable = (text) => typeof text === 'string' && text.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(text);
const need = (condition, message) => {
  if (!condition) throw new Error(message);
};

export function loadRegistry(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('registry is missing or not valid JSON');
  }
  const only = (value, keys, where) => {
    need(value && typeof value === 'object' && !Array.isArray(value), `${where}: must be an object`);
    for (const key of Object.keys(value)) need(keys.includes(key), `${where}: unknown field "${key}"`);
  };
  only(raw, ['treasury', 'agents'], 'registry');
  need(isAccountAddress(raw.treasury), 'registry.treasury: invalid account address');
  only(raw.agents, Object.keys(raw.agents ?? {}), 'registry.agents');
  const agents = new Map();
  for (const [alias, agent] of Object.entries(raw.agents)) {
    const where = `registry.agents.${alias}`;
    need(ALIAS_RE.test(alias), `${where}: invalid alias`);
    only(agent, ['account', 'badgeToken', 'caps'], where);
    need(isAccountAddress(agent.account) && agent.account !== raw.treasury, `${where}.account: invalid`);
    need(isTokenAddress(agent.badgeToken), `${where}.badgeToken: invalid`);
    only(agent.caps, Object.keys(ASSETS), `${where}.caps`);
    const caps = new Map();
    for (const [asset, cap] of Object.entries(agent.caps)) {
      only(cap, ['perClaim', 'perDay'], `${where}.caps.${asset}`);
      caps.set(asset, { perClaim: parseUnits(cap.perClaim), perDay: parseUnits(cap.perDay) });
    }
    agents.set(alias, { account: agent.account, badgeToken: agent.badgeToken, caps });
  }
  return { treasury: raw.treasury, agents };
}

export function hashFile(path) {
  const handle = openSync(path, 'r');
  try {
    const info = fstatSync(handle);
    need(info.isFile(), 'evidence is not a regular file');
    need(info.size > 0 && info.size <= EVIDENCE_MAX, 'evidence file is empty or larger than 50 MB');
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(65536);
    for (let read = readSync(handle, buffer); read > 0; read = readSync(handle, buffer)) hash.update(buffer.subarray(0, read));
    return hash.digest('hex');
  } finally {
    closeSync(handle);
  }
}

function evidenceOf({ file, commit }) {
  need((file === undefined) !== (commit === undefined), 'give exactly one of: evidence file, commit hash');
  if (file !== undefined) {
    need(printable(file) && file.length <= 500, 'evidence path is invalid');
    return { evidenceKind: 'file', evidenceRef: file, evidenceSha256: hashFile(file) };
  }
  // Full ids only: short forms would let one commit be claimed twice.
  need(typeof commit === 'string' && /^([0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(commit), 'commit must be a full 40 or 64 character hash');
  const full = commit.toLowerCase();
  return { evidenceKind: 'commit', evidenceRef: full, evidenceSha256: sha256(full) };
}

export const claimHashOf = (c) => sha256(canonical({
  version: 1, id: c.id, alias: c.alias, account: c.account, title: c.title, evidenceKind: c.evidenceKind,
  evidenceSha256: c.evidenceSha256, asset: c.asset, amount: c.amount, createdAt: c.createdAt,
}));

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export class Payroll {
  constructor({ dir, registryPath, badge = badgeChecker(), node, now = () => new Date() }) {
    Object.assign(this, { dir, registryPath, badge, now });
    this.makeNode = () => (this.node ??= node ?? testnetNode());
  }

  // The agent CLI and the review server are separate processes, so every read or change takes a
  // directory lock and replays the verified ledger. The work inside is synchronous and short.
  locked(work) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = join(this.dir, 'lock');
    for (let attempt = 0; ; attempt += 1) {
      try {
        mkdirSync(lock);
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (attempt >= 200) throw new Error(`ledger is locked; if no payroll process is running, remove ${lock}`);
        pause(25);
      }
    }
    let ledger;
    try {
      ledger = new Ledger(this.dir, this.now);
      const claims = new Map();
      const apply = ({ event, data }) => {
        if (event === 'claim') claims.set(data.id, { ...data });
        else Object.assign(claims.get(data.id), data);
      };
      ledger.entries.forEach(apply);
      return work(claims, (event, data) => apply(ledger.append(event, data)));
    } finally {
      ledger?.close();
      rmdirSync(lock);
    }
  }

  list() {
    return this.locked((claims) => [...claims.values()]);
  }

  get(id) {
    return this.locked((claims) => this.find(claims, id));
  }

  find(claims, id) {
    const claim = claims.get(id);
    need(claim, 'no such claim');
    return claim;
  }

  usedOn(claims, alias, asset, date, exceptId) {
    let total = 0n;
    for (const c of claims.values()) {
      if (c.id !== exceptId && c.alias === alias && c.asset === asset && LIVE.has(c.status) && c.createdAt.startsWith(date)) total += BigInt(c.amount);
    }
    return total;
  }

  // Returns a refusal reason, or null. Used when filing and again before every human step.
  refusal(claims, c) {
    const agent = loadRegistry(this.registryPath).agents.get(c.alias);
    if (!agent) return 'alias is not in the registry';
    if (c.account !== agent.account) return 'account does not match the registry';
    const caps = agent.caps.get(c.asset);
    if (!caps) return 'asset is not allowed for this alias';
    if (BigInt(c.amount) > caps.perClaim) return 'amount is above the per-claim cap';
    if (this.usedOn(claims, c.alias, c.asset, c.createdAt.slice(0, 10), c.id) + BigInt(c.amount) > caps.perDay) return 'daily cap would be exceeded';
    for (const other of claims.values()) {
      if (other.id !== c.id && other.evidenceSha256 === c.evidenceSha256 && LIVE.has(other.status)) return 'this evidence was already claimed';
    }
    return null;
  }

  // The official check must pass and the badge must be owned by the registered account.
  async badgeRefusal(alias, account) {
    const agent = loadRegistry(this.registryPath).agents.get(alias);
    if (!agent) return 'alias is not in the registry';
    return (await this.badge(agent.badgeToken, account)) ? null : 'official badge check failed or the badge belongs to another account';
  }

  // account is optional: if the agent states one, it has to be the registered one.
  async file({ alias, title, file, commit, asset, amount, account }) {
    need(typeof alias === 'string' && ALIAS_RE.test(alias), 'invalid alias');
    need(printable(title) && title.length <= TITLE_MAX, `title must be 1-${TITLE_MAX} printable characters`);
    need(Object.hasOwn(ASSETS, asset), `asset must be one of: ${Object.keys(ASSETS).join(', ')}`);
    parseUnits(amount);
    const registered = loadRegistry(this.registryPath).agents.get(alias);
    need(registered, 'alias is not in the registry');
    const draft = { id: randomUUID(), alias, account: account ?? registered.account, title, ...evidenceOf({ file, commit }), asset, amount, createdAt: this.now().toISOString() };
    need(isAccountAddress(draft.account), 'invalid account address');
    const early = this.locked((claims) => this.refusal(claims, draft));
    const badge = early ? null : await this.badgeRefusal(alias, draft.account);
    return this.locked((claims, record) => {
      const why = early ?? badge ?? this.refusal(claims, draft);
      record('claim', { ...draft, claimHash: claimHashOf(draft), status: why ? 'refused' : 'pending', why: why ?? '' });
      return this.find(claims, draft.id);
    });
  }

  // One state change, allowed only from the listed states.
  move(id, from, change) {
    return this.locked((claims, record) => {
      const claim = this.find(claims, id);
      need(from.includes(claim.status), `claim is ${claim.status}; this needs: ${from.join(' or ')}`);
      record('update', { id, ...change(claim, claims) });
      return this.find(claims, id);
    });
  }

  async checked(id, from, change) {
    const before = this.get(id);
    const badge = await this.badgeRefusal(before.alias, before.account);
    return this.move(id, from, (claim, claims) => {
      const why = badge ?? this.refusal(claims, claim);
      need(!why, why);
      return change(claim, claims);
    });
  }

  // expected is what the human was shown.
  approve(id, expected) {
    const claim = this.get(id);
    need(expected && ['account', 'asset', 'amount', 'claimHash'].every((k) => expected[k] === claim[k]), 'what was shown does not match the stored claim');
    return this.checked(id, ['pending'], () => ({ status: 'approved', why: 'approved by the operator' }));
  }

  reject(id) {
    return this.move(id, ['pending', 'approved'], () => ({ status: 'rejected', why: 'rejected by the operator' }));
  }

  // Locks the claim before the wallet is opened, so it cannot be sent twice.
  async prepare(id) {
    let treasury;
    const claim = await this.checked(id, ['approved'], () => {
      treasury = loadRegistry(this.registryPath).treasury;
      return { status: 'signing', treasury, why: 'handed to the wallet' };
    });
    return buildJob(claim, treasury);
  }

  submitted(id, txHash) {
    need(typeof txHash === 'string' && /^[0-9a-fA-F]{64}$/.test(txHash), 'transaction hash must be 64 hex characters');
    const hash = txHash.toLowerCase();
    return this.move(id, ['signing', 'mismatch'], (claim, claims) => {
      need(![...claims.values()].some((c) => c.id !== id && c.txHash === hash), 'this transaction is already recorded for another claim');
      return { status: 'submitted', txHash: hash, why: 'waiting for finalization' };
    });
  }

  walletError(id, message) {
    const text = String(message).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 200);
    return this.move(id, ['signing'], () => ({ why: `wallet reported: ${text}. Check the wallet history before releasing.` }));
  }

  // Only after the human has checked that nothing was (correctly) sent.
  release(id) {
    return this.move(id, ['signing', 'mismatch'], () => ({ status: 'approved', txHash: '', why: 'released by the operator' }));
  }

  async confirm(id) {
    const claim = this.get(id);
    need(claim.status === 'submitted', `claim is ${claim.status}, not submitted`);
    const node = this.makeNode();
    await node.assertTestnet();
    const result = await node.outcome(claim.txHash);
    if (result.state !== 'finalized') return { ...claim, chain: result.state };
    const problems = result.success ? matchPayment(claim, claim.treasury, result) : [];
    return this.move(id, ['submitted'], (current) => {
      need(current.txHash === claim.txHash, 'the transaction changed while it was being checked');
      if (!result.success) return { status: 'approved', txHash: '', why: `transaction ${claim.txHash} was rejected by the chain` };
      if (problems.length) return { status: 'mismatch', why: `finalized, but ${problems.join('; ')}` };
      return { status: 'paid', blockHash: result.blockHash, why: 'finalized; sender, recipient, asset, amount and memo match' };
    });
  }
}
