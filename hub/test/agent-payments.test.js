import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AccountAddress, BlockHash, CcdAmount, SequenceNumber, TransactionHash,
  TransactionSummaryType, TransactionKindString, TransactionEventTag,
  getAccountTransactionHash } from '@concordium/web-sdk';
import { Cbor, TokenAmount, TokenHolder, TokenId } from '@concordium/web-sdk/plt';
import { buildTransaction, checkNetwork, digestTransaction } from '../agent-payments/chain.js';
import { openOrders } from '../agent-payments/orders.js';
import { preview, reconcileHash, send } from '../agent-payments/payment.js';
import { decimalUnits, GENESIS, parsePolicy, paymentIntent } from '../agent-payments/policy.js';

const fromByte = value => AccountAddress.fromBuffer(Buffer.alloc(32, value));
const sender = fromByte(1);
const target = fromByte(2);
const other = fromByte(3);
const tokenId = TokenId.fromString('EUDemo');
const base58 = AccountAddress.toBase58;
const block = BlockHash.fromHexString('a'.repeat(64));
const signerConfig = { python: 'python3', connectionModule: '/example/connector.py' };
const keySource = {
  entry: 1, dsn: 'example_db', table: 'SIGNING_NOTES',
  columns: { entry: 'ENTRY_ID', agent: 'AGENT_ALIAS', text: 'NOTE_TEXT' },
};

function fixture(t, asset = 'CCD', options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'io-agent-payments-'));
  const oldMask = process.umask(0o077);
  let orders;
  try { orders = openOrders(directory); } finally { process.umask(oldMask); }
  t.after(() => { orders.close(); rmSync(directory, { recursive: true, force: true }); });
  const policy = parsePolicy({ signer: signerConfig, agents: { 'agent-test': { address: base58(sender), keySource } },
    destinations: { 'recipient-test': base58(target), 'other-test': base58(other) } });
  const request = { agentId: 'agent-test', alias: 'recipient-test', asset, units: '1500000', order: 'order-test-001' };
  const intent = paymentIntent(policy, request);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const verifyKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const calls = { broadcast: 0, sign: 0, public: 0, token: 0 };
  const records = new Map();
  const signer = ({ operation, intent: approved, nonce, expiry }) => {
    if (operation === 'public') {
      calls.public++;
      return { publicKey: options.nonMatching ? '0'.repeat(64) : verifyKey };
    }
    calls.sign++;
    const digest = digestTransaction(buildTransaction(approved, nonce, expiry));
    const signature = sign(null, Buffer.from(digest, 'hex'), privateKey).toString('hex');
    return { digest, signature };
  };
  let nextNonce = 12n;
  const node = {
    async getConsensusStatus() {
      return { genesisBlock: BlockHash.fromHexString(options.genesis ?? GENESIS), lastFinalizedBlock: block };
    },
    async getBlockInfo() { return { blockSlotTime: new Date(Date.now() + 180_000) }; },
    async getAccountInfo(address) {
      return { accountAddress: address, accountThreshold: options.threshold ?? 1,
        accountNonce: SequenceNumber.create(nextNonce),
        accountAvailableBalance: CcdAmount.fromMicroCcd(options.ccd ?? 100_000_000n),
        accountCredentials: { 3: { value: { contents: { credentialPublicKeys: {
          threshold: 1, keys: { 4: { schemeId: 'Ed25519', verifyKey } },
        } } } } },
        accountTokens: [{ id: tokenId, state: { balance: TokenAmount.create(2_000_000n, 6),
          moduleState: Cbor.encode({ allowList: !(options.disallow && base58(address) === base58(target)) }) } }],
      };
    },
    async getNextAccountNonce() {
      await options.beforeNonce?.();
      return { nonce: SequenceNumber.create(nextNonce), allFinal: !options.notFinal };
    },
    async getTokenInfo() {
      calls.token++;
      return { id: tokenId, state: { decimals: 6, moduleState: Cbor.encode({
        name: 'EUDemo', allowList: true, denyList: false, paused: false,
        burnable: false, mintable: false,
      }) } };
    },
    async sendAccountTransaction(tx, signatures) {
      calls.broadcast++;
      assert.deepEqual(Object.keys(signatures), ['3']);
      assert.deepEqual(Object.keys(signatures[3]), ['4']);
      const hash = getAccountTransactionHash(tx, signatures);
      assert.equal(orders.byHash(intent.sender, hash).status, 'pending');
      if (options.neverSeen) throw new Error('Network failure before acceptance');
      nextNonce++;
      const to = options.wrongRecipient ? other : target;
      const units = options.wrongAmount ? 1500001n : 1500000n;
      const summary = { hash: TransactionHash.fromHexString(hash), sender,
        type: TransactionSummaryType.AccountTransaction, cost: 123n };
      if (options.reject) {
        Object.assign(summary, { transactionType: TransactionKindString.Failed, rejectReason: { tag: 'RejectedInMock' } });
      } else if (asset === 'CCD') {
        Object.assign(summary, { transactionType: TransactionKindString.Transfer,
          transfer: { to, amount: CcdAmount.fromMicroCcd(units) } });
      } else {
        Object.assign(summary, { transactionType: TransactionKindString.TokenUpdate, events: [{
          tag: TransactionEventTag.TokenTransfer, tokenId,
          from: TokenHolder.fromAccountAddress(sender), to: TokenHolder.fromAccountAddress(to),
          amount: TokenAmount.create(units, 6),
        }] });
      }
      records.set(hash, { status: 'finalized', outcome: { blockHash: block, summary } });
      if (options.lostResponse) throw new Error('Lost response after acceptance');
      if (options.wrongHash) return TransactionHash.fromHexString('f'.repeat(64));
      return TransactionHash.fromHexString(hash);
    },
    async getBlockItemStatus(hash) {
      const item = records.get(TransactionHash.toHexString(hash));
      if (!item) throw Object.assign(new Error('not found'), { code: 5 });
      return item;
    },
  };
  const pay = (input = intent, store = orders) => send(node, store, signer, input, { waitMs: 0 });
  return { calls, directory, intent, node, orders, pay, policy, request };
}

test('vista previa CCD no llama al firmante ni al envío', async t => {
  const { node, intent, calls } = fixture(t);
  const result = await preview(node, intent);
  assert.equal(result.units, '1500000');
  assert.equal(result.reserveMicroCCD, '10000000');
  assert.deepEqual(calls, { broadcast: 0, sign: 0, public: 0, token: 0 });
});

test('el SDK valida el PLT y exige allowlist', async t => {
  const { node, intent, calls } = fixture(t, 'EUDemo', { disallow: true });
  await assert.rejects(preview(node, intent), /not (allowed|on the allow list)/i);
  assert.ok(calls.token >= 2);
  assert.equal(calls.broadcast, 0);
});

test('rechaza alias no aprobado, topes y precisión inválida', t => {
  const { policy, request } = fixture(t);
  assert.throws(() => paymentIntent(policy, { ...request, alias: 'unknown-target' }), /Destino no aprobado/);
  assert.throws(() => paymentIntent(policy, { ...request, units: '10000000001' }), /tope/);
  assert.throws(() => paymentIntent(policy, { ...request, asset: 'EUDemo', units: '100000001' }), /tope/);
  assert.throws(() => decimalUnits('1.0000001'), /decimales/);
  assert.equal(decimalUnits('10000.000000'), 10_000_000_000n);
});

test('rechaza otra red, pendientes, saldo insuficiente y envío sin orden', async t => {
  let f = fixture(t, 'CCD', { genesis: '0'.repeat(64) });
  await assert.rejects(checkNetwork(f.node), /génesis/);
  f = fixture(t, 'CCD', { notFinal: true });
  await assert.rejects(f.pay(), /sin finalizar/);
  assert.equal(f.calls.sign, 0);
  f = fixture(t, 'CCD', { ccd: 11_499_999n });
  await assert.rejects(f.pay(), /reserva/);
  await assert.rejects(f.pay({ ...f.intent, order: undefined }), /--orden/);
  assert.equal(f.calls.broadcast, 0);
});

test('requiere clave de la cuenta y respeta umbral', async t => {
  for (const options of [{ nonMatching: true }, { threshold: 2 }]) {
    const { pay, calls } = fixture(t, 'CCD', options);
    await assert.rejects(pay(), /credencial|umbral/);
    assert.equal(calls.sign, 0);
    assert.equal(calls.broadcast, 0);
  }
});

for (const asset of ['CCD', 'EUDemo']) {
  test(`finaliza ${asset} verificando la firma y los datos del evento`, async t => {
    const { pay, calls } = fixture(t, asset);
    const result = await pay();
    assert.equal(result.status, 'finalized');
    assert.equal(result.feeMicroCCD, '123');
    assert.equal(calls.broadcast, 1);
  });
}

test('la orden repetida entre conexiones devuelve el mismo hash; datos distintos fallan', async t => {
  const { pay, calls, directory, intent } = fixture(t);
  const first = await pay();
  const reopened = openOrders(directory);
  try {
    const second = await pay(intent, reopened);
    assert.equal(second.hash, first.hash);
    await assert.rejects(pay({ ...intent, units: '2000000' }, reopened), /datos distintos/);
    assert.equal(calls.broadcast, 1);
  } finally { reopened.close(); }
});

test('reserva por cuenta sin bloquear otras cuentas durante la consulta al nodo', async t => {
  let entered, resume;
  const inPreflight = new Promise(resolve => { entered = resolve; });
  const continuePreflight = new Promise(resolve => { resume = resolve; });
  const { pay, calls, intent, directory } = fixture(t, 'CCD', {
    lostResponse: true, beforeNonce: () => { entered(); return continuePreflight; },
  });
  const reopened = openOrders(directory);
  const first = pay();
  try {
    await inPreflight;
    await assert.rejects(pay({ ...intent, order: 'order-test-002' }, reopened), /pago abierto en preparación/);
    const otherIntent = { ...intent, sender: base58(other), order: 'order-other-001' };
    const otherLease = reopened.reserve(otherIntent).lease;
    assert.ok(otherLease.id);
    reopened.release(otherLease);
  } finally {
    resume();
    try { await first; } finally { reopened.close(); }
  }
  assert.equal(calls.broadcast, 1);
});

test('respuesta perdida o hash distinto: reconcilia el hash guardado sin retransmitir', async t => {
  for (const options of [{ lostResponse: true }, { wrongHash: true }]) {
    const { pay, calls, node, orders, intent } = fixture(t, 'CCD', options);
    const first = await pay();
    assert.equal(first.status, 'pending');
    if (options.wrongHash) {
      assert.equal(first.nodeHash, 'f'.repeat(64));
      assert.ok(first.warning.includes(first.nodeHash) && first.warning.includes(first.hash));
    }
    assert.equal((await reconcileHash(node, orders, intent.sender, first.hash)).status, 'finalized');
    assert.equal(calls.broadcast, 1);
  }
});

test('libera la cuenta tras vencimiento finalizado con nonce no consumido', async t => {
  const { pay, calls, node, orders, intent, directory } = fixture(t, 'CCD', { neverSeen: true });
  let time = Date.now();
  const withClock = openOrders(directory, () => time);
  try {
    const stale = withClock.reserve(intent).lease;
    time += 180_001;
    const current = withClock.reserve(intent).lease;
    assert.notEqual(current.id, stale.id);
    assert.throws(() => withClock.persist(intent, stale, {}), /Venció la reserva/);
    withClock.release(stale);
    assert.throws(() => withClock.reserve(intent), /pago abierto en preparación/);
    withClock.release(current);
  } finally { withClock.close(); }
  const first = await pay();
  const reconciled = await reconcileHash(node, orders, intent.sender, first.hash);
  assert.equal(reconciled.status, 'expired');
  assert.equal((await pay()).status, 'expired');
  assert.equal(calls.broadcast, 1);
});

test('rechazo en el bloque queda registrado como rechazo', async t => {
  const { pay } = fixture(t, 'CCD', { reject: true });
  assert.equal((await pay()).status, 'rejected');
});

test('importe o destino divergente no se marca exitoso ni se libera la cuenta', async t => {
  for (const [asset, options] of [['CCD', { wrongAmount: true }], ['EUDemo', { wrongRecipient: true }]]) {
    const { pay, calls, orders, intent } = fixture(t, asset, options);
    await assert.rejects(pay(), /difiere de la orden/);
    assert.equal(orders.byOrder(intent).status, 'pending');
    assert.equal(calls.broadcast, 1);
  }
});


test('el origen configurable admite un filtro de identidad y rechaza identificadores SQL no válidos', () => {
  const config = source => ({ signer: signerConfig, agents: { 'agent-test': { address: base58(sender), keySource: source } },
    destinations: { 'recipient-test': base58(target) } });
  const withIdentity = { ...keySource, identity: 42, columns: { ...keySource.columns, identity: 'AGENT_IDENTITY' } };
  assert.deepEqual(parsePolicy(config(withIdentity)).agents.get('agent-test').keySource, withIdentity);
  assert.throws(() => parsePolicy(config({ ...keySource, table: 'SIGNING_NOTES WHERE 1=1' })), /Origen de firma/);
  assert.throws(() => parsePolicy(config({ ...keySource, identity: 42 })), /Campos de configuración/);
  assert.throws(() => parsePolicy(config({ ...keySource, columns: { ...keySource.columns, text: 'NOTE_TEXT, SECRET' } })), /Origen de firma/);
});
