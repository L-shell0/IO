import {
  AccountAddress, AccountTransactionType, BlockHash, CcdAmount, SequenceNumber,
  TransactionEventTag, TransactionExpiry, TransactionHash, TransactionKindString,
  TransactionSummaryType, getAccountTransactionSignDigest,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { CborAccountAddress, Token, TokenAmount, TokenId, createTokenUpdatePayload } from '@concordium/web-sdk/plt';
import { FEE_RESERVE, GENESIS } from './policy.js';

const EUDemo = TokenId.fromString('EUDemo');
const address = AccountAddress.fromBase58;
const base58 = AccountAddress.toBase58;
const microCcd = amount => BigInt(CcdAmount.toMicroCcd(amount).toString());

function pltTransfer(intent) {
  return { recipient: CborAccountAddress.fromAccountAddress(address(intent.recipient)),
    amount: TokenAmount.create(BigInt(intent.units), 6) };
}

export function buildTransaction(intent, nonce, expiry) {
  const header = { sender: address(intent.sender), nonce: SequenceNumber.create(BigInt(nonce)),
    expiry: TransactionExpiry.fromEpochSeconds(BigInt(expiry)) };
  return intent.asset === 'CCD'
    ? { type: AccountTransactionType.Transfer, header,
        payload: { toAddress: address(intent.recipient), amount: CcdAmount.fromMicroCcd(BigInt(intent.units)) } }
    : { type: AccountTransactionType.TokenUpdate, header,
        payload: createTokenUpdatePayload(EUDemo, { transfer: pltTransfer(intent) }) };
}

export function digestTransaction(transaction) {
  return Buffer.from(getAccountTransactionSignDigest(transaction, 1n)).toString('hex');
}

export function matchCredential(account, publicKey) {
  if (account.accountThreshold !== 1 || !/^[a-f0-9]{64}$/.test(publicKey)) {
    throw new Error('El firmante no puede satisfacer el umbral de la cuenta.');
  }
  const matches = [];
  for (const [credentialIndex, credential] of Object.entries(account.accountCredentials)) {
    const fields = credential?.value?.contents?.credentialPublicKeys;
    if (fields?.threshold !== 1) continue;
    for (const [keyIndex, key] of Object.entries(fields.keys)) {
      if (key?.schemeId === 'Ed25519' && key.verifyKey.toLowerCase() === publicKey) matches.push({ credentialIndex, keyIndex });
    }
  }
  if (matches.length !== 1) throw new Error('La clave pública no identifica una credencial válida y única en cadena.');
  return matches[0];
}

export async function checkNetwork(node) {
  if (BlockHash.toHexString((await node.getConsensusStatus()).genesisBlock) !== GENESIS) {
    throw new Error('El génesis no corresponde a Concordium testnet.');
  }
}

export async function preflight(node, intent) {
  const sender = address(intent.sender);
  const [account, destination, next] = await Promise.all([
    node.getAccountInfo(sender), node.getAccountInfo(address(intent.recipient)), node.getNextAccountNonce(sender),
  ]);
  if (base58(account.accountAddress) !== intent.sender || base58(destination.accountAddress) !== intent.recipient) {
    throw new Error('Usa las direcciones canónicas de las cuentas finalizadas.');
  }
  if (next.allFinal !== true) throw new Error('El remitente tiene transacciones sin finalizar.');
  const available = microCcd(account.accountAvailableBalance);
  const required = FEE_RESERVE + (intent.asset === 'CCD' ? BigInt(intent.units) : 0n);
  if (available < required) throw new Error('Saldo CCD disponible insuficiente para el pago y la reserva de comisión.');
  if (intent.asset === 'EUDemo') {
    const token = await Token.fromId(node, EUDemo);
    if (token.info.state.decimals !== 6) throw new Error('El token EUDemo no usa seis decimales.');
    await Token.validateTransfer(token, sender, pltTransfer(intent));
  }
  return { account, available, nonce: next.nonce.value.toString() };
}

export function verifyFinalized(intent, hash, outcome) {
  const summary = outcome?.summary;
  if (summary?.type !== TransactionSummaryType.AccountTransaction
      || TransactionHash.toHexString(summary.hash) !== hash || base58(summary.sender) !== intent.sender) {
    throw new Error('La transacción finalizada no coincide con el hash o el remitente.');
  }
  const evidence = { block: BlockHash.toHexString(outcome.blockHash), feeMicroCCD: String(summary.cost) };
  if (summary.transactionType === TransactionKindString.Failed) {
    return { status: 'rejected', reason: summary.rejectReason?.tag ?? 'unknown', ...evidence };
  }
  const units = BigInt(intent.units);
  if (intent.asset === 'CCD') {
    if (summary.transactionType !== TransactionKindString.Transfer
        || base58(summary.transfer.to) !== intent.recipient || microCcd(summary.transfer.amount) !== units) {
      throw new Error('La transferencia CCD finalizada difiere de la orden.');
    }
  } else {
    const transfers = summary.events?.filter(event => event?.tag === TransactionEventTag.TokenTransfer);
    const transfer = transfers?.[0];
    if (summary.transactionType !== TransactionKindString.TokenUpdate || transfers?.length !== 1
        || transfer.tokenId.toString() !== 'EUDemo'
        || transfer.from?.type !== 'account' || base58(transfer.from.address) !== intent.sender
        || transfer.to?.type !== 'account' || base58(transfer.to.address) !== intent.recipient
        || transfer.amount.decimals !== 6 || transfer.amount.value !== units) {
      throw new Error('El evento EUDemo finalizado difiere de la orden.');
    }
  }
  return { status: 'finalized', ...evidence };
}

export function testnetNode() {
  return new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 8000 });
}
