import { createPublicKey, verify } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { AccountAddress, BlockHash, getAccountTransactionHash, TransactionHash } from '@concordium/web-sdk';
import { buildTransaction, digestTransaction, matchCredential, preflight, verifyFinalized } from './chain.js';
import { FEE_RESERVE } from './policy.js';

export async function preview(node, intent) {
  const { available, nonce } = await preflight(node, intent);
  return { mode: 'preview', network: 'Concordium testnet', ...intent,
    decimals: 6, availableMicroCCD: String(available), reserveMicroCCD: String(FEE_RESERVE), nonce, signed: false };
}

function receipt(row) {
  return { ...JSON.parse(row.intent), hash: row.hash, status: row.status,
    ...(row.evidence ? JSON.parse(row.evidence) : {}) };
}

export async function reconcile(node, orders, row) {
  if (row.status !== 'pending') return receipt(row);
  let response;
  try {
    response = await node.getBlockItemStatus(TransactionHash.fromHexString(row.hash));
  } catch (error) {
    if (error.code !== 5 && error.code !== 'NOT_FOUND') throw error;
    const { lastFinalizedBlock } = await node.getConsensusStatus();
    const block = await node.getBlockInfo(lastFinalizedBlock);
    if (block.blockSlotTime.getTime() > Number(row.expiry) * 1000) {
      const sender = AccountAddress.fromBase58(JSON.parse(row.intent).sender);
      const account = await node.getAccountInfo(sender, lastFinalizedBlock);
      if (account.accountNonce.value <= BigInt(row.nonce)) {
        return receipt(orders.settle(row, {
          status: 'expired', block: BlockHash.toHexString(lastFinalizedBlock),
          reason: 'El bloque finalizado pasó el vencimiento y el nonce sigue sin consumirse.',
        }));
      }
      return { ...receipt(row), nodeStatus: 'not_found',
        warning: 'El nonce ya se consumió y el nodo no reconoce el hash. La cuenta requiere revisión.' };
    }
    return { ...receipt(row), nodeStatus: 'not_found' };
  }
  if (response.status !== 'finalized') return { ...receipt(row), nodeStatus: response.status };
  return receipt(orders.settle(row, verifyFinalized(JSON.parse(row.intent), row.hash, response.outcome)));
}

export function reconcileHash(node, orders, sender, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Hash inválido.');
  const row = orders.byHash(sender, hash);
  if (!row) throw new Error('El hash no pertenece a una orden de esta cuenta.');
  return reconcile(node, orders, row);
}

export async function send(node, orders, signer, intent, { waitMs = 90_000, poll = setTimeout } = {}) {
  if (!intent.order) throw new Error('Para enviar debes especificar --orden.');
  const { row: existing, lease } = orders.reserve(intent);
  if (existing) return receipt(existing);

  let row, transaction, signatures;
  try {
    const { account, nonce } = await preflight(node, intent);
    const { publicKey } = signer({ operation: 'public' });
    const { credentialIndex, keyIndex } = matchCredential(account, publicKey);
    const expiry = String(Math.floor(Date.now() / 1000) + 120);
    transaction = buildTransaction(intent, nonce, expiry);
    const digest = digestTransaction(transaction);
    const reply = signer({ operation: 'sign', intent, nonce, expiry, expectedPublicKey: publicKey });
    if (reply.digest !== digest || !/^[a-f0-9]{128}$/.test(reply.signature)) throw new Error('Respuesta del firmante inválida.');
    const key = createPublicKey({ key: Buffer.from('302a300506032b6570032100' + publicKey, 'hex'),
      format: 'der', type: 'spki' });
    if (!verify(null, Buffer.from(digest, 'hex'), key, Buffer.from(reply.signature, 'hex'))) {
      throw new Error('La firma no corresponde a la credencial finalizada.');
    }
    signatures = { [credentialIndex]: { [keyIndex]: reply.signature } };
    const hash = getAccountTransactionHash(transaction, signatures);
    // No broadcast can occur until persist has committed the hash and cleared the lease.
    row = orders.persist(intent, lease, { hash, nonce, expiry });
  } catch (error) {
    orders.release(lease);
    throw error;
  }

  let returnedHash;
  try {
    returnedHash = TransactionHash.toHexString(await node.sendAccountTransaction(transaction, signatures));
  } catch {
    // Submission may have reached the node. The persisted hash is the only reconciliation target.
    return { ...receipt(row), warning: `Envío incierto. Consulta --status ${row.hash}.` };
  }
  if (returnedHash !== row.hash) {
    return { ...receipt(row), nodeHash: returnedHash,
      warning: `El nodo devolvió ${returnedHash}; el hash local es ${row.hash}. Consulta --status ${row.hash}.` };
  }
  const deadline = Date.now() + waitMs;
  do {
    let result;
    try {
      result = await reconcile(node, orders, row);
    } catch (error) {
      if (error.code === undefined) throw new Error(`${error.message} Consulta --status ${row.hash}.`);
    }
    if (result?.status && result.status !== 'pending') return result;
    if (Date.now() >= deadline) break;
    await poll(2_000);
  } while (Date.now() < deadline);
  return { ...receipt(row), warning: `Aún sin finalidad. Consulta --status ${row.hash}.` };
}
