// Throwaway keys, a temporary private data directory and a mock node. Nothing here touches a network.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountAddress } from '@concordium/web-sdk';
import { Engine } from '../src/engine.js';
import { addClient, loadConfig } from '../src/settings.js';

export const randomAddress = () => AccountAddress.toBase58(AccountAddress.fromBuffer(randomBytes(32)));

export function throwawayWallet(environment = 'testnet') {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const jwk = privateKey.export({ format: 'jwk' });
  const signKey = Buffer.from(jwk.d, 'base64url').toString('hex');
  const verifyKey = Buffer.from(jwk.x, 'base64url').toString('hex');
  const address = randomAddress();
  return {
    address, signKey, publicKey,
    export: {
      type: 'concordium-browser-wallet-account', v: 1, environment,
      value: { accountKeys: { keys: { 0: { keys: { 0: { signKey, verifyKey } }, threshold: 1 } }, threshold: 1 }, credentials: { 0: '00' }, address },
    },
  };
}

export const save = (path, value) => {
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  chmodSync(path, 0o600);
};

export function fixture(t, { config = {}, wallet = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'h-'));
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.reverse()) await stop(); // daemons first, then their directory
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, 'keys'), { mode: 0o700 });
  const payee = randomAddress();
  const wallets = { 'agent-a': throwawayWallet(), 'agent-b': throwawayWallet() };
  const rules = () => ({
    enabled: true,
    expires: '2027-01-01T00:00:00Z',
    assets: {
      CCD: { maxPerPayment: '100', maxPerDay: '250', approvalAbove: '50' },
      EUDemo: { maxPerPayment: '100', maxPerDay: '250', approvalAbove: '50' },
    },
    payees: [{ address: payee, label: 'shop' }],
    ...wallet,
  });
  const policy = { killSwitch: false, wallets: { 'agent-a': rules(), 'agent-b': rules() } };
  save(join(dir, 'config.json'), { listenPort: 0, node: { host: 'unused.invalid', port: 1, tls: true }, dryRun: false, ...config });
  save(join(dir, 'policy.json'), policy);
  save(join(dir, 'clients.json'), { clients: [] });
  for (const [alias, w] of Object.entries(wallets)) save(join(dir, 'keys', `${alias}.export`), w.export);
  const tokens = { 'agent-a': addClient(dir, 'agent-a'), 'agent-b': addClient(dir, 'agent-b') };
  const clock = { time: Date.parse('2026-12-05T12:00:00Z') };
  const f = {
    dir, payee, wallets, policy, tokens, clock, cleanups,
    now: () => new Date(clock.time),
    writePolicy: () => save(join(dir, 'policy.json'), policy),
    chain: mockChain(),
    logs: [],
    badgeResult: true,
    engines: [],
    engine() {
      const engine = new Engine({ dir, config: loadConfig(dir), chain: f.chain, badge: async () => f.badgeResult, now: f.now, log: (line) => f.logs.push(line) });
      f.engines.push(engine);
      return engine;
    },
    pay: (amount, extra = {}) => ({ idempotencyKey: `key-${randomBytes(6).toString('hex')}`, asset: 'CCD', amount, payee, reason: 'test purchase', ...extra }),
  };
  return f;
}

export function mockChain() {
  const chain = {
    submitted: [],
    testnet: true,
    failSubmit: false,
    result: { state: 'received' },
    finalizedTime: null,
    async assertTestnet() {
      if (!chain.testnet) throw new Error('the node is not on Concordium testnet; refusing');
    },
    async lastFinalizedTime() { return chain.finalizedTime; },
    async nextNonce() {
      await new Promise((r) => setImmediate(r));
      return 1n;
    },
    async tokenDecimals() { return 6; },
    async balances() { return { CCD: 1000n, EUDemo: 0n }; },
    async submit(transaction) {
      if (chain.failSubmit) throw new Error('connection reset');
      const { Transaction } = await import('@concordium/web-sdk/transactions');
      const hash = Buffer.from(Transaction.getAccountTransactionHash(transaction)).toString('hex');
      chain.submitted.push({ hash, transaction });
      return hash;
    },
    async status() { return chain.result; },
  };
  return chain;
}
