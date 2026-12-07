import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkNetwork, testnetNode } from './chain.js';
import { lookupMemos } from './memos.js';
import { openOrders } from './orders.js';
import { preview, reconcileHash, send } from './payment.js';
import { dataDir, decimalUnits, loadPolicy, paymentIntent } from './policy.js';

const USAGE = 'node agent-payments/pay.mjs --para ALIAS --activo CCD|EUDemo --monto N [--orden ID --enviar]\n'
  + 'node agent-payments/pay.mjs --status HASH\n'
  + 'node agent-payments/pay.mjs --memos HASH';

function worker(python, agentId, request) {
  const env = { ...process.env, AGENT_ID: agentId };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  // Match the runtime executing this CLI for the isolated policy check.
  env.PATH = dirname(process.execPath) + ':' + (env.PATH ?? '');
  const result = spawnSync(python, ['-I', '-B', fileURLToPath(new URL('./staff-signer.py', import.meta.url))],
    { input: JSON.stringify(request), encoding: 'utf8', env, timeout: 45_000, maxBuffer: 16_384 });
  if (result.status !== 0) throw new Error('El firmante aislado no pudo procesar la petición.');
  return JSON.parse(result.stdout);
}

async function main() {
  process.umask(0o077);
  const { values } = parseArgs({ options: {
    para: { type: 'string' }, activo: { type: 'string' }, monto: { type: 'string' },
    orden: { type: 'string' }, enviar: { type: 'boolean' }, status: { type: 'string' },
    memos: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (values.memos !== undefined) {
    if (Object.keys(values).length !== 1) throw new Error('--memos requiere solo el hash.');
    const node = testnetNode();
    await checkNetwork(node);
    const result = await lookupMemos(node, values.memos);
    console.log(JSON.stringify(result, (_, value) => typeof value === 'bigint' ? String(value) : value, 2));
    if (result.status !== 'finalized') process.exitCode = 2;
    return;
  }

  const agentId = process.env.AGENT_ID;
  const policy = loadPolicy();
  const wallet = policy.agents.get(agentId);
  if (!wallet) throw new Error('AGENT_ID no está autorizado.');
  const node = testnetNode();

  if (values.status) {
    if (Object.keys(values).length !== 1) throw new Error('--status requiere solo el hash.');
    await checkNetwork(node);
    const orders = openOrders(dataDir());
    try {
      const result = await reconcileHash(node, orders, wallet.address, values.status);
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== 'finalized') process.exitCode = 2;
    } finally {
      orders.close();
    }
    return;
  }
  if (!values.para || !values.activo || !values.monto || (values.enviar && !values.orden)) throw new Error(USAGE);
  const intent = paymentIntent(policy,
    { agentId, alias: values.para, asset: values.activo, units: String(decimalUnits(values.monto)), order: values.orden });
  await checkNetwork(node);
  if (!values.enviar) {
    console.log(JSON.stringify(await preview(node, intent), null, 2));
    return;
  }
  const orders = openOrders(dataDir());
  try {
    const result = await send(node, orders, request => worker(policy.signer.python, agentId, request), intent);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'finalized') process.exitCode = 2;
  } finally {
    orders.close();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Error inesperado.');
  process.exitCode = 1;
});
