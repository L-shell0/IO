// This process independently reconstructs the signing digest from the approved local policy.
import { readFileSync } from 'node:fs';
import { buildTransaction, checkNetwork, digestTransaction, matchCredential, preflight, testnetNode } from './chain.js';
import { loadPolicy, paymentIntent } from './policy.js';

try {
  const request = JSON.parse(readFileSync(0, 'utf8'));
  const agentId = process.env.AGENT_ID;
  const policy = loadPolicy();
  const agent = policy.agents.get(agentId);
  if (!agent) throw new Error('AGENT_ID inválido.');
  const result = { keySource: agent.keySource, connectionModule: policy.signer.connectionModule };
  if (request.operation === 'sign') {
    const intent = paymentIntent(policy, { ...request.intent, agentId });
    if (!intent.order || JSON.stringify(intent) !== JSON.stringify(request.intent)) throw new Error('Orden rechazada.');
    const validUint = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= (1n << 64n) - 1n;
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (!validUint(request.nonce) || !validUint(request.expiry)
        || BigInt(request.expiry) <= now || BigInt(request.expiry) > now + 120n) {
      throw new Error('Nonce o vencimiento inválidos.');
    }
    const node = testnetNode();
    await checkNetwork(node);
    const { account, nonce } = await preflight(node, intent);
    if (nonce !== request.nonce) throw new Error('El nonce cambió antes de firmar.');
    matchCredential(account, request.expectedPublicKey);
    result.digest = digestTransaction(buildTransaction(intent, request.nonce, request.expiry));
  } else if (request.operation !== 'public') {
    throw new Error('Operación inválida.');
  }
  process.stdout.write(JSON.stringify(result));
} catch {
  process.exitCode = 1;
}
