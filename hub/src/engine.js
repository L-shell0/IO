// Payment state machine. The ledger is the only store: state is rebuilt from it at start-up, and
// every change is written to it before the next step is taken. All changes run one at a time.
import { createHash, randomUUID } from 'node:crypto';
import { ASSETS, IDEMPOTENCY_RE, REASON_MAX } from './constants.js';
import { Ledger, canonical } from './ledger.js';
import { isAccountAddress, loadPolicy } from './settings.js';
import { buildAndSign } from './tx.js';
import { parseUnits } from './units.js';
import { loadWallet } from './wallets.js';

// These reserve part of the daily limit until their outcome is known.
const OPEN = new Set(['pending_approval', 'authorized', 'signed', 'submitted', 'committed', 'unknown']);
const REQUEST_FIELDS = ['idempotencyKey', 'asset', 'amount', 'payee', 'reason'];

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const day = (iso) => iso.slice(0, 10);
const clip = (value) => (typeof value === 'string' ? value.slice(0, REASON_MAX) : `<${typeof value}>`);
const printable = (text) => !/[\p{C}\p{Zl}\p{Zp}]/u.test(text);

export class Engine {
  constructor({ dir, config, chain, badge, now = () => new Date(), log = () => {} }) {
    Object.assign(this, { dir, config, chain, badge, now, log });
    this.ledger = new Ledger(dir, now);
    this.payments = new Map();
    this.keys = new Map();
    for (const entry of this.ledger.entries) this.apply(entry);
    this.queue = Promise.resolve();
    this.recover();
  }

  exclusive(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  apply({ ts, event, data }) {
    if (event === 'request') {
      const payment = { ...data, createdAt: ts, status: { refused: 'refused', needs_approval: 'pending_approval', allowed: 'authorized' }[data.decision] };
      this.payments.set(data.id, payment);
      this.keys.set(`${data.wallet}\n${data.idempotencyKey}`, data.id);
      return;
    }
    const payment = this.payments.get(data.id);
    if (!payment) return;
    if (event === 'signed') {
      Object.assign(payment, { status: 'signed', txHash: data.txHash, nonce: data.nonce, txExpiry: data.txExpiry, signedAt: ts, dryRun: data.dryRun });
    } else if (event === 'status') {
      payment.status = data.status;
      if (data.why !== undefined) payment.why = data.why;
    }
  }

  record(event, data) {
    this.apply(this.ledger.append(event, data));
  }

  setStatus(id, status, why) {
    this.record('status', { id, status, why });
    this.log(`payment ${id}: ${status}`);
  }

  // Nothing is ever re-sent after a restart.
  recover() {
    for (const payment of this.payments.values()) {
      if (payment.status === 'authorized') this.setStatus(payment.id, 'error', 'restarted before signing; nothing was sent');
      else if (payment.status === 'signed') {
        if (payment.dryRun) this.setStatus(payment.id, 'dry_run', 'dry run: not submitted');
        else this.setStatus(payment.id, 'unknown', 'restarted during submission');
      }
    }
  }

  spentToday(wallet, asset, exceptId) {
    const today = day(this.now().toISOString());
    let total = 0n;
    for (const p of this.payments.values()) {
      if (p.wallet !== wallet || p.asset !== asset || p.id === exceptId) continue;
      const settled = (p.status === 'finalized' || (p.status === 'dry_run' && this.config.dryRun)) && day(p.signedAt) === today;
      if (OPEN.has(p.status) || settled) total += BigInt(p.amount);
    }
    return total;
  }

  // Default deny. Returns { refuse } or { units, needsApproval, rules }.
  evaluate(wallet, { asset, amount, payee }, exceptId) {
    let policy;
    try {
      policy = loadPolicy(this.dir);
    } catch (error) {
      this.log(`policy unusable: ${error.message}`);
      return { refuse: 'policy file is missing or invalid' };
    }
    if (policy.killSwitch) return { refuse: 'kill switch is on' };
    const rules = policy.wallets.get(wallet);
    if (!rules) return { refuse: 'no policy for this wallet' };
    if (!rules.enabled) return { refuse: 'wallet is disabled' };
    if (this.now().getTime() >= rules.expires) return { refuse: 'policy has expired' };
    const limits = typeof asset === 'string' ? rules.assets.get(asset) : undefined;
    if (!limits) return { refuse: 'asset is not allowed' };
    let units;
    try {
      units = parseUnits(amount);
    } catch (error) {
      return { refuse: error.message };
    }
    if (typeof payee !== 'string' || !rules.payees.has(payee)) return { refuse: 'payee is not on the allow list' };
    if (units > limits.maxPerPayment) return { refuse: 'amount is above the per-payment maximum' };
    if (this.spentToday(wallet, asset, exceptId) + units > limits.maxPerDay) return { refuse: 'daily limit would be exceeded' };
    return { units, needsApproval: units > limits.approvalAbove, rules };
  }

  async badgeRefusal(wallet, rules, payee) {
    if (rules.requirePayeeBadge) {
      if (!(await this.badge(rules.payees.get(payee).badgeToken, payee))) return 'payee did not pass the badge check';
    }
    if (rules.requireSenderBadge) {
      let address;
      try {
        address = loadWallet(this.dir, wallet).address;
      } catch (error) {
        this.log(error.message);
        return 'sender wallet is not available';
      }
      if (!(await this.badge(rules.senderBadgeToken, address))) return 'sender did not pass the badge check';
    }
    return null;
  }

  view(p) {
    return {
      paymentId: p.id, status: p.status, asset: p.asset, amount: p.amount, payee: p.payee, reason: p.reason,
      why: p.why, txHash: p.txHash, dryRun: p.dryRun, createdAt: p.createdAt,
    };
  }

  request(wallet, body) {
    return this.exclusive(async () => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError(400, 'body must be a JSON object');
      const extra = Object.keys(body).filter((k) => !REQUEST_FIELDS.includes(k));
      if (extra.length) throw new RequestError(400, 'unknown field in request');
      const { idempotencyKey, asset, amount, payee, reason } = body;
      this.sweepApprovals();
      if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_RE.test(idempotencyKey)) {
        throw new RequestError(400, 'idempotencyKey must be 8-128 characters of A-Z a-z 0-9 . _ : -');
      }
      const fields = { asset: clip(asset), amount: clip(amount), payee: clip(payee), reason: clip(reason) };
      const fingerprint = createHash('sha256')
        .update(canonical({ asset: asset ?? null, amount: amount ?? null, payee: payee ?? null, reason: reason ?? null })).digest('hex');
      const earlier = this.payments.get(this.keys.get(`${wallet}\n${idempotencyKey}`));
      if (earlier) {
        if (earlier.fingerprint !== fingerprint) throw new RequestError(409, 'idempotencyKey was already used for a different request');
        return this.view(earlier);
      }
      let verdict;
      if (typeof reason !== 'string' || !reason.trim() || reason.length > REASON_MAX || !printable(reason)) {
        verdict = { refuse: `reason must be 1-${REASON_MAX} printable characters` };
        fields.reason = '<rejected>';
      } else if (!isAccountAddress(payee)) {
        verdict = { refuse: 'payee is not a valid account address' };
      } else {
        verdict = this.evaluate(wallet, body);
        if (!verdict.refuse) {
          const refused = await this.badgeRefusal(wallet, verdict.rules, payee);
          // Re-evaluated after the wait: the policy or the kill switch may have changed.
          verdict = refused ? { refuse: refused } : this.evaluate(wallet, body);
        }
      }
      const id = randomUUID();
      const decision = verdict.refuse ? 'refused' : verdict.needsApproval ? 'needs_approval' : 'allowed';
      this.record('request', { id, wallet, idempotencyKey, fingerprint, ...fields, decision, why: verdict.refuse });
      this.log(`payment ${id}: ${decision}`);
      if (decision === 'allowed') await this.execute(id);
      return this.view(this.payments.get(id));
    });
  }

  // Signs and (unless dry run) submits an authorized payment.
  async execute(id) {
    const p = this.payments.get(id);
    let signed;
    try {
      await this.chain.assertTestnet();
      const wallet = loadWallet(this.dir, p.wallet);
      const { token, decimals } = ASSETS[p.asset];
      if (token !== null && (await this.chain.tokenDecimals(token)) !== decimals) throw new Error('token decimals differ from the expected value');
      let nonce = BigInt(await this.chain.nextNonce(wallet.address));
      for (const other of this.payments.values()) {
        if (other.wallet === p.wallet && ['submitted', 'committed'].includes(other.status) && BigInt(other.nonce) >= nonce) nonce = BigInt(other.nonce) + 1n;
      }
      // Last look before signing.
      const verdict = this.evaluate(p.wallet, p, id);
      if (verdict.refuse) {
        this.setStatus(id, 'refused', verdict.refuse);
        return;
      }
      const txExpiry = Math.floor(this.now().getTime() / 1000) + this.config.txExpiryMinutes * 60;
      signed = await buildAndSign({ wallet, nonce, asset: p.asset, units: verdict.units, payee: p.payee, expirySeconds: txExpiry });
      this.record('signed', { id, txHash: signed.txHash, nonce: nonce.toString(), txExpiry, dryRun: this.config.dryRun });
    } catch (error) {
      if (this.ledger.broken) throw error;
      this.log(`payment ${id}: not signed: ${error.message}`);
      this.setStatus(id, 'error', 'could not sign; nothing was sent (see the daemon log)');
      return;
    }
    if (this.config.dryRun) {
      this.setStatus(id, 'dry_run', 'dry run: signed, not submitted');
      return;
    }
    try {
      const returned = await this.chain.submit(signed.transaction);
      if (returned !== signed.txHash) throw new Error('node returned a different transaction hash');
    } catch (error) {
      this.log(`payment ${id}: submission unclear: ${error.message}`);
      this.setStatus(id, 'unknown', 'submission result unknown; amount stays reserved');
      return;
    }
    this.setStatus(id, 'submitted', 'sent to the node, waiting for finalization');
  }

  // Human decisions. Reachable only through the admin socket.
  approve(id, expected) {
    return this.exclusive(async () => {
      this.sweepApprovals();
      const p = this.payments.get(id);
      if (!p) throw new RequestError(404, 'no such payment');
      if (p.status !== 'pending_approval') throw new RequestError(409, `payment is ${p.status}, not pending approval`);
      if (!expected || expected.wallet !== p.wallet || expected.asset !== p.asset || expected.amount !== p.amount || expected.payee !== p.payee) {
        throw new RequestError(409, 'what was shown does not match the stored payment');
      }
      let verdict = this.evaluate(p.wallet, p, id);
      if (!verdict.refuse) {
        const refused = await this.badgeRefusal(p.wallet, verdict.rules, p.payee);
        verdict = refused ? { refuse: refused } : verdict;
      }
      if (verdict.refuse) {
        this.setStatus(id, 'refused', `at approval: ${verdict.refuse}`);
      } else {
        this.setStatus(id, 'authorized', 'approved by the operator');
        await this.execute(id);
      }
      return this.view(this.payments.get(id));
    });
  }

  reject(id) {
    return this.exclusive(() => {
      const p = this.payments.get(id);
      if (!p) throw new RequestError(404, 'no such payment');
      if (p.status !== 'pending_approval') throw new RequestError(409, `payment is ${p.status}, not pending approval`);
      this.setStatus(id, 'rejected', 'rejected by the operator');
      return this.view(p);
    });
  }

  sweepApprovals() {
    const limit = this.now().getTime() - this.config.approvalTtlMinutes * 60_000;
    for (const p of this.payments.values()) {
      if (p.status === 'pending_approval' && Date.parse(p.createdAt) <= limit) this.setStatus(p.id, 'expired', 'approval window passed');
    }
  }

  // Follows submitted transactions to finalization.
  reconcile() {
    return this.exclusive(async () => {
      this.sweepApprovals();
      const waiting = [...this.payments.values()].filter((p) => ['submitted', 'committed', 'unknown'].includes(p.status));
      if (!waiting.length) return;
      await this.chain.assertTestnet();
      for (const p of waiting) {
        try {
          await this.follow(p);
        } catch (error) {
          if (this.ledger.broken) throw error;
          this.log(`payment ${p.id}: status check failed: ${error.message}`);
        }
      }
    });
  }

  async follow(p) {
    const result = await this.chain.status(p.txHash);
    if (result.state === 'finalized') {
      if (result.success) this.setStatus(p.id, 'finalized', 'finalized on chain');
      else this.setStatus(p.id, 'failed', 'finalized but rejected by the chain; the fee may have been charged');
    } else if (result.state === 'committed') {
      if (p.status !== 'committed') this.setStatus(p.id, 'committed', 'in a block, not final yet');
    } else if (result.state === 'received') {
      if (p.status === 'unknown') this.setStatus(p.id, 'submitted', 'the node has the transaction');
    } else {
      // Released only once the chain itself is safely past the transaction's expiry.
      const finalized = await this.chain.lastFinalizedTime();
      if (finalized && finalized.getTime() > (p.txExpiry + 60) * 1000) this.setStatus(p.id, 'expired', 'never reached the chain before expiring');
    }
  }

  status(wallet, id) {
    return this.exclusive(() => {
      this.sweepApprovals();
      const p = this.payments.get(id);
      if (!p || p.wallet !== wallet) throw new RequestError(404, 'no such payment');
      return this.view(p);
    });
  }

  async balance(wallet) {
    const { address } = loadWallet(this.dir, wallet);
    await this.chain.assertTestnet();
    const balances = await this.chain.balances(address);
    const policy = loadPolicy(this.dir);
    const rules = policy.wallets.get(wallet);
    const assets = {};
    for (const [name, spec] of Object.entries(ASSETS)) {
      const limits = rules?.assets.get(name);
      assets[name] = {
        decimals: spec.decimals,
        balance: (balances[name] ?? 0n).toString(),
        limits: limits && {
          maxPerPayment: limits.maxPerPayment.toString(), maxPerDay: limits.maxPerDay.toString(),
          approvalAbove: limits.approvalAbove.toString(), usedToday: this.spentToday(wallet, name).toString(),
        },
      };
    }
    return { wallet, address, network: 'testnet', dryRun: this.config.dryRun, killSwitch: policy.killSwitch, assets };
  }

  list(all = false) {
    return this.exclusive(() => {
      this.sweepApprovals();
      return [...this.payments.values()].filter((p) => all || OPEN.has(p.status)).map((p) => this.describe(p));
    });
  }

  describe(p) {
    let label;
    try {
      label = loadPolicy(this.dir).wallets.get(p.wallet)?.payees.get(p.payee)?.label;
    } catch { /* shown without a label */ }
    return { ...this.view(p), wallet: p.wallet, payeeLabel: label, daemonMode: this.config.dryRun ? 'DRY RUN' : 'LIVE (testnet)' };
  }

  show(id) {
    return this.exclusive(() => {
      this.sweepApprovals();
      const p = this.payments.get(id);
      if (!p) throw new RequestError(404, 'no such payment');
      return this.describe(p);
    });
  }

  note(action) {
    return this.exclusive(() => this.record('admin', { id: null, action }));
  }

  close() {
    return this.exclusive(() => this.ledger.close());
  }
}
