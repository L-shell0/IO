import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { AccountAddress } from '@concordium/web-sdk';
import { ALIAS_RE, ASSETS, IDEMPOTENCY_RE } from '../src/constants.js';
import { checkAncestors, checkPrivate, readPrivateJson } from '../src/fsutil.js';
import { parseUnits } from '../src/units.js';

export const MAX = Object.freeze({ CCD: 10_000_000_000n, EUDemo: 100_000_000n });
export const FEE_RESERVE = 10_000_000n;
export const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Configuración inválida.');
  return value;
}
function exactFields(value, keys) {
  if (Object.keys(record(value)).sort().join() !== keys.sort().join()) throw new Error('Campos de configuración inválidos.');
}
const SQL_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const sqlName = name => typeof name === 'string' && SQL_IDENTIFIER.test(name);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

function parseKeySource(source) {
  exactFields(source, ['entry', 'dsn', 'table', 'columns', ...(Object.hasOwn(record(source), 'identity') ? ['identity'] : [])]);
  exactFields(source.columns, ['entry', 'agent', 'text', ...(Object.hasOwn(source, 'identity') ? ['identity'] : [])]);
  if (!positiveInteger(source.entry)
      || typeof source.dsn !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(source.dsn)
      || typeof source.table !== 'string' || source.table.split('.').length > 2
      || !source.table.split('.').every(sqlName)
      || !Object.values(source.columns).every(sqlName)
      || new Set(Object.values(source.columns).map(name => name.toLowerCase())).size !== Object.keys(source.columns).length
      || (Object.hasOwn(source, 'identity') && !positiveInteger(source.identity))) {
    throw new Error('Origen de firma inválido.');
  }
  return source;
}

function address(value) {
  if (typeof value !== 'string' || AccountAddress.toBase58(AccountAddress.fromBase58(value)) !== value) {
    throw new Error('Dirección Base58 inválida.');
  }
  return value;
}

export const dataDir = () => join(homedir(), '.config/io-agent-payments');

export function loadPolicy(dir = dataDir()) {
  checkPrivate(dir, 'dir');
  checkAncestors(dir);
  return parsePolicy(readPrivateJson(join(dir, 'config.json')));
}

export function parsePolicy(raw) {
  exactFields(raw, ['agents', 'destinations', 'signer']);
  exactFields(raw.signer, ['python', 'connectionModule']);
  const { python, connectionModule } = raw.signer;
  if (typeof python !== 'string' || (!isAbsolute(python) && !/^[A-Za-z0-9._-]+$/.test(python))
      || typeof connectionModule !== 'string' || !isAbsolute(connectionModule)) {
    throw new Error('Configura el ejecutable de Python y la ruta absoluta del módulo de conexión.');
  }
  const agents = new Map();
  for (const [alias, entry] of Object.entries(record(raw.agents))) {
    exactFields(entry, ['address', 'keySource']);
    if (!ALIAS_RE.test(alias)) throw new Error('Alias de remitente inválido.');
    agents.set(alias, { address: address(entry.address), keySource: parseKeySource(entry.keySource) });
  }
  const destinations = new Map();
  for (const [alias, value] of Object.entries(record(raw.destinations))) {
    if (!ALIAS_RE.test(alias)) throw new Error('Alias de destinatario inválido.');
    destinations.set(alias, address(value));
  }
  return { agents, destinations, signer: { python, connectionModule } };
}

export function decimalUnits(text) {
  if (typeof text !== 'string' || !/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/.test(text)) {
    throw new Error('Usa un monto positivo con hasta seis decimales.');
  }
  const [whole, fraction = ''] = text.split('.');
  return parseUnits(String(BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))));
}

export function paymentIntent(policy, { agentId, alias, asset, units, order }) {
  const agent = policy.agents.get(agentId);
  if (!agent) throw new Error('AGENT_ID no está autorizado.');
  if (!ALIAS_RE.test(alias) || !policy.destinations.has(alias)) throw new Error('Destino no aprobado.');
  if (!Object.hasOwn(ASSETS, asset)) throw new Error('Usa CCD o EUDemo.');
  if (parseUnits(units) > MAX[asset]) throw new Error('El monto supera el tope por pago.');
  if (order !== undefined && (typeof order !== 'string' || !IDEMPOTENCY_RE.test(order))) throw new Error('ID de orden inválido.');
  const recipient = policy.destinations.get(alias);
  if (walletId(agent.address) === walletId(recipient)) throw new Error('No se permite un pago a la propia cuenta.');
  return { agentId, sender: agent.address, alias, recipient, asset, units, order };
}

export function walletId(text) {
  // Account aliases share the first 29 bytes.
  return Buffer.from(AccountAddress.toBuffer(AccountAddress.fromBase58(text))).subarray(0, 29).toString('hex');
}
