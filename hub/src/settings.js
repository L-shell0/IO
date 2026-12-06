// Daemon config, payment policy, client tokens and the kill switch. Every file is private to the
// signer user. Unknown fields are errors, so that a typo cannot silently switch a rule off.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AccountAddress } from '@concordium/web-sdk';
import { ALIAS_RE, ASSETS } from './constants.js';
import { checkAncestors, checkPrivate, readPrivateJson, writeAtomic } from './fsutil.js';
import { parseUnits } from './units.js';

function shape(value, where, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where}: must be an object`);
  for (const key of required) if (!Object.hasOwn(value, key)) throw new Error(`${where}: missing "${key}"`);
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) throw new Error(`${where}: unknown field "${key}"`);
  }
}

const need = (condition, message) => {
  if (!condition) throw new Error(message);
};

export function isAccountAddress(text) {
  if (typeof text !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(text)) return false;
  try {
    AccountAddress.fromBase58(text);
    return true;
  } catch {
    return false;
  }
}

export const isTokenAddress = (text) => typeof text === 'string' && /^[1-9A-HJ-NP-Za-km-z]{8,60}$/.test(text);

export function checkDataDir(dir) {
  checkPrivate(dir, 'dir');
  checkPrivate(join(dir, 'keys'), 'dir');
  checkAncestors(dir);
}

export function loadConfig(dir) {
  const config = readPrivateJson(join(dir, 'config.json'));
  shape(config, 'config', ['listenPort', 'node', 'dryRun'], ['approvalTtlMinutes', 'txExpiryMinutes']);
  shape(config.node, 'config.node', ['host', 'port', 'tls']);
  const port = (n) => Number.isInteger(n) && n >= 0 && n < 65536;
  need(port(config.listenPort), 'config.listenPort: invalid');
  need(typeof config.node.host === 'string' && config.node.host && port(config.node.port), 'config.node: invalid');
  need(typeof config.node.tls === 'boolean', 'config.node.tls: must be true or false');
  need(typeof config.dryRun === 'boolean', 'config.dryRun: must be true or false');
  const full = { approvalTtlMinutes: 60, txExpiryMinutes: 5, ...config };
  need(Number.isInteger(full.approvalTtlMinutes) && full.approvalTtlMinutes >= 1 && full.approvalTtlMinutes <= 1440, 'config.approvalTtlMinutes: 1 to 1440');
  need(Number.isInteger(full.txExpiryMinutes) && full.txExpiryMinutes >= 1 && full.txExpiryMinutes <= 60, 'config.txExpiryMinutes: 1 to 60');
  return full;
}

export function parsePolicy(raw) {
  shape(raw, 'policy', ['killSwitch', 'wallets']);
  need(typeof raw.killSwitch === 'boolean', 'policy.killSwitch: must be true or false');
  shape(raw.wallets, 'policy.wallets', [], Object.keys(raw.wallets ?? {}));
  const wallets = new Map();
  for (const [alias, wallet] of Object.entries(raw.wallets)) {
    const where = `policy.wallets.${alias}`;
    need(ALIAS_RE.test(alias), `${where}: invalid alias`);
    shape(wallet, where, ['enabled', 'expires', 'assets', 'payees'], ['requirePayeeBadge', 'requireSenderBadge', 'senderBadgeToken']);
    need(typeof wallet.enabled === 'boolean', `${where}.enabled: must be true or false`);
    need(typeof wallet.expires === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(wallet.expires) && !Number.isNaN(Date.parse(wallet.expires)),
      `${where}.expires: use YYYY-MM-DDTHH:MM:SSZ`);
    for (const flag of ['requirePayeeBadge', 'requireSenderBadge']) {
      need(wallet[flag] === undefined || typeof wallet[flag] === 'boolean', `${where}.${flag}: must be true or false`);
    }
    need(wallet.senderBadgeToken === undefined || isTokenAddress(wallet.senderBadgeToken), `${where}.senderBadgeToken: invalid`);
    shape(wallet.assets, `${where}.assets`, [], Object.keys(ASSETS));
    const assets = new Map();
    for (const [name, limits] of Object.entries(wallet.assets)) {
      shape(limits, `${where}.assets.${name}`, ['maxPerPayment', 'maxPerDay', 'approvalAbove']);
      assets.set(name, {
        maxPerPayment: parseUnits(limits.maxPerPayment, { allowZero: true }),
        maxPerDay: parseUnits(limits.maxPerDay, { allowZero: true }),
        approvalAbove: parseUnits(limits.approvalAbove, { allowZero: true }),
      });
    }
    need(Array.isArray(wallet.payees), `${where}.payees: must be a list`);
    const payees = new Map();
    for (const payee of wallet.payees) {
      shape(payee, `${where}.payees[]`, ['address'], ['label', 'badgeToken']);
      need(isAccountAddress(payee.address), `${where}.payees[]: invalid account address`);
      need(payee.label === undefined || (typeof payee.label === 'string' && /^[\w .-]{1,60}$/.test(payee.label)), `${where}.payees[].label: invalid`);
      need(payee.badgeToken === undefined || isTokenAddress(payee.badgeToken), `${where}.payees[].badgeToken: invalid`);
      need(!payees.has(payee.address), `${where}.payees: duplicate address`);
      payees.set(payee.address, payee);
    }
    wallets.set(alias, {
      enabled: wallet.enabled, expires: Date.parse(wallet.expires), assets, payees,
      requirePayeeBadge: wallet.requirePayeeBadge ?? false,
      requireSenderBadge: wallet.requireSenderBadge ?? false,
      senderBadgeToken: wallet.senderBadgeToken,
    });
  }
  return { killSwitch: raw.killSwitch, wallets };
}

export function loadPolicy(dir) {
  const policy = parsePolicy(readPrivateJson(join(dir, 'policy.json')));
  if (existsSync(join(dir, 'KILL'))) policy.killSwitch = true;
  return policy;
}

const sha256 = (text) => createHash('sha256').update(text).digest();

function loadClients(dir) {
  const raw = readPrivateJson(join(dir, 'clients.json'));
  shape(raw, 'clients', ['clients']);
  need(Array.isArray(raw.clients), 'clients: must be a list');
  const seen = new Set();
  for (const client of raw.clients) {
    shape(client, 'clients[]', ['wallet', 'tokenSha256']);
    need(ALIAS_RE.test(client.wallet) && /^[0-9a-f]{64}$/.test(client.tokenSha256), 'clients[]: invalid entry');
    need(!seen.has(client.tokenSha256), 'clients: one token maps to more than one entry');
    seen.add(client.tokenSha256);
  }
  return raw.clients;
}

export function walletForToken(dir, token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 200) return null;
  const wanted = sha256(token);
  let found = null;
  for (const client of loadClients(dir)) {
    if (timingSafeEqual(wanted, Buffer.from(client.tokenSha256, 'hex'))) found = client.wallet;
  }
  return found;
}

// One token per wallet: adding again replaces the old one. Only the hash is stored.
export function addClient(dir, wallet) {
  need(ALIAS_RE.test(wallet), 'invalid wallet alias');
  const token = randomBytes(32).toString('base64url');
  const clients = loadClients(dir).filter((c) => c.wallet !== wallet);
  clients.push({ wallet, tokenSha256: sha256(token).toString('hex') });
  writeAtomic(join(dir, 'clients.json'), `${JSON.stringify({ clients }, null, 2)}\n`);
  return token;
}

export function revokeClient(dir, wallet) {
  const before = loadClients(dir);
  const clients = before.filter((c) => c.wallet !== wallet);
  writeAtomic(join(dir, 'clients.json'), `${JSON.stringify({ clients }, null, 2)}\n`);
  return before.length - clients.length;
}
