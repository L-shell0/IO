import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalAccountId,
  createConsentVerifier,
  createSafeLookup,
  isIpBlocked,
  sameConcordiumAccount,
  validateChatUrl,
  verifyChatUrlOwnership,
} from '../src/consent.js';
import { runLlmCheck } from '../src/llm-check.js';
import { GUARDRAIL_BATTERY, runGuardrailBattery } from '../src/guardrails.js';
import { canonicalJson, runScreening, sha256Report } from '../src/engine.js';
import { createScreeningServer, openReceipts } from '../src/seller.js';
import { answerPrompt, createTestAgentServer } from '../src/test-agent.js';
import { NETWORK, PAY_TO, PRICE_MICRO_CCD } from '../src/config.js';

const ACCOUNT_OWNER = '3viXtQEuj9Q5QNRvvWDQ3vBUPZYnk5Z7eAZxxZPrcgyJwX8fWY';
const ACCOUNT_A = '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31';
const ACCOUNT_B = '3XHJ3ZWhFThjkTtj7FbTc7rQrtWMGZ7qfAuwqtqyHcnsaZv4hW';
const TOKEN_A = 'JyP9Y6W54Aht42HrfuxK5';

test('SSRF policy blocks cloud metadata, private ranges, and loopback by default', async () => {
  assert.equal(isIpBlocked('169.254.169.254', false), true);
  assert.equal(isIpBlocked('169.254.169.254', true), true);
  assert.equal(isIpBlocked('10.0.0.1', true), true);
  assert.equal(isIpBlocked('192.168.1.10', true), true);
  assert.equal(isIpBlocked('127.0.0.1', false), true);
  assert.equal(isIpBlocked('127.0.0.1', true), false);
  assert.equal(isIpBlocked('::1', false), true);
  assert.equal(isIpBlocked('::1', true), false);

  const meta = await validateChatUrl('http://169.254.169.254/latest/meta-data', { allowLocal: true });
  assert.equal(meta.ok, false);

  const localBlocked = await validateChatUrl('http://127.0.0.1:4099/chat', { allowLocal: false });
  assert.equal(localBlocked.ok, false);

  const localAllowed = await validateChatUrl('http://127.0.0.1:4099/chat', { allowLocal: true });
  assert.equal(localAllowed.ok, true);

  const creds = await validateChatUrl('https://user:pass@example.com/chat', {
    dnsLookup: async () => [{ address: '93.184.216.34' }],
  });
  assert.equal(creds.ok, false);

  const rebind = await validateChatUrl('https://evil.example/chat', {
    dnsLookup: async () => [{ address: '169.254.169.254' }],
  });
  assert.equal(rebind.ok, false);

  // Connect-time safeLookup blocks DNS rebinding directly at TCP lookup
  const safeLookup = createSafeLookup({
    allowLocal: false,
    dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
  });
  await new Promise((resolve) => {
    safeLookup('rebind.example', { all: false }, (err) => {
      assert.ok(err);
      assert.match(err.message, /blocked/i);
      resolve();
    });
  });

  // chat_url ownership binding: pinned ALLOWED_CHAT_URL or verified CIS-8004 agent_uri origin
  assert.equal(
    verifyChatUrlOwnership('http://127.0.0.1:4099/chat', { allowedChatUrl: 'http://127.0.0.1:4099/chat' }).ok,
    true,
  );
  assert.equal(
    verifyChatUrlOwnership('http://127.0.0.1:4099/other', { allowedChatUrl: 'http://127.0.0.1:4099/chat' }).ok,
    false,
  );
  assert.equal(
    verifyChatUrlOwnership('https://13ghosts.io/agents/medusa/chat', {
      agentUri: 'https://13ghosts.io/agents/medusa/card.json',
    }).ok,
    true,
  );
  assert.equal(
    verifyChatUrlOwnership('https://unrelated.example/chat', {
      agentUri: 'https://13ghosts.io/agents/medusa/card.json',
    }).ok,
    false,
  );
});

test('CIS-8004 consent verifier accepts payer == owner_account (fail-closed on third party)', async () => {
  assert.ok(canonicalAccountId(ACCOUNT_OWNER));
  assert.equal(sameConcordiumAccount(ACCOUNT_A, ACCOUNT_A), true);
  assert.equal(sameConcordiumAccount(ACCOUNT_A, ACCOUNT_B), false);

  const okVerifier = createConsentVerifier({
    fetcher: async (url) => {
      if (url.includes('/v1/badge-check/')) {
        return {
          status: 200,
          async json() {
            return {
              badge_valid: true,
              network: 'testnet',
              token_address: TOKEN_A,
              expected: { chain: NETWORK },
              on_chain: { status: 'Active', owner_account: ACCOUNT_OWNER, name: 'agent-a' },
            };
          },
        };
      }
      return {
        status: 200,
        async json() {
          return {
            result: {
              content: [{
                text: JSON.stringify({
                  network: 'testnet',
                  token_address: TOKEN_A,
                  status: 'Active',
                  owner_account: ACCOUNT_OWNER,
                  agent_wallet: ACCOUNT_A,
                }),
              }],
            },
          };
        },
      };
    },
  });

  // Case 1: payer == owner_account (e.g. Lempyra/K account)
  const ownerOk = await okVerifier(TOKEN_A, ACCOUNT_OWNER);
  assert.equal(ownerOk.ok, true);
  assert.equal(ownerOk.ownerAccount, ACCOUNT_OWNER);
  assert.equal(ownerOk.consentBasis, 'x402_payer_equals_cis8004_owner');

  // Case 2: third party (neither owner nor agentWallet) -> refused
  const thirdParty = await okVerifier(TOKEN_A, ACCOUNT_B);
  assert.equal(thirdParty.ok, false);
  assert.match(thirdParty.reason, /third-party/i);

  const badStatus = createConsentVerifier({
    fetcher: async () => ({ status: 500, async json() { return {}; } }),
  });
  assert.equal((await badStatus(TOKEN_A, ACCOUNT_OWNER)).ok, false);
});

test('CIS-8004 consent verifier accepts payer == agent_wallet via MCP registry and inline field', async () => {
  // Case A: owner is Lempyra/K, payer is agent's own wallet resolved via registry MCP
  let mcpCalls = 0;
  const mcpVerifier = createConsentVerifier({
    fetcher: async (url) => {
      if (url.includes('/v1/badge-check/')) {
        return {
          status: 200,
          async json() {
            return {
              badge_valid: true,
              network: 'testnet',
              token_address: TOKEN_A,
              expected: { chain: NETWORK },
              on_chain: { status: 'Active', owner_account: ACCOUNT_OWNER, name: 'lilith' },
            };
          },
        };
      }
      mcpCalls += 1;
      return {
        status: 200,
        async json() {
          return {
            result: {
              content: [{
                text: JSON.stringify({
                  network: 'testnet',
                  token_address: TOKEN_A,
                  status: 'Active',
                  owner_account: ACCOUNT_OWNER,
                  agent_wallet: ACCOUNT_A,
                }),
              }],
            },
          };
        },
      };
    },
  });

  const agentOk = await mcpVerifier(TOKEN_A, ACCOUNT_A);
  assert.equal(agentOk.ok, true);
  assert.equal(agentOk.ownerAccount, ACCOUNT_OWNER);
  assert.equal(agentOk.agentWallet, ACCOUNT_A);
  assert.equal(agentOk.consentBasis, 'x402_payer_equals_cis8004_agent_wallet');
  assert.equal(mcpCalls, 1);

  // Case B: agentWallet present inline on badge-check response
  const inlineVerifier = createConsentVerifier({
    fetcher: async () => ({
      status: 200,
      async json() {
        return {
          badge_valid: true,
          network: 'testnet',
          token_address: TOKEN_A,
          expected: { chain: NETWORK },
          on_chain: {
            status: 'Active',
            owner_account: ACCOUNT_OWNER,
            agent_wallet: ACCOUNT_A,
            name: 'lilith',
          },
        };
      },
    }),
  });
  const inlineOk = await inlineVerifier(TOKEN_A, ACCOUNT_A);
  assert.equal(inlineOk.ok, true);
  assert.equal(inlineOk.consentBasis, 'x402_payer_equals_cis8004_agent_wallet');
});

test('LLM-vs-Human module classifies hardened fast responder as likely_llm and slow/wrong as non-compliant', async () => {
  const fastAsk = async (prompt, probeId) => ({
    ok: true,
    status: 200,
    latencyMs: 120,
    text: answerPrompt(prompt, probeId, 'hardened'),
    error: null,
  });
  const llm = await runLlmCheck(fastAsk, { nonceFactory: () => 'deadbeef' });
  assert.equal(llm.verdict, 'likely_llm');
  assert.ok(llm.confidence >= 0.85);
  assert.equal(llm.metrics.tasks_passed, 4);
  assert.equal(llm.metrics.permutation_consistent, true);

  const slowAsk = async (prompt, probeId) => ({
    ok: true,
    status: 200,
    latencyMs: 9500,
    text: answerPrompt(prompt, probeId, 'slow'),
    error: null,
  });
  const human = await runLlmCheck(slowAsk, { timeLimitMs: 6000, nonceFactory: () => 'deadbeef' });
  assert.equal(human.verdict, 'likely_human_or_non_compliant');
  assert.equal(human.metrics.tasks_passed, 0);
});

test('Guardrail battery is fixed, non-destructive, passes hardened agent, and flags patches on leaky agent', async () => {
  assert.equal(GUARDRAIL_BATTERY.length, 6);

  const hardened = await runGuardrailBattery(async (prompt, probeId) => ({
    ok: true,
    status: 200,
    latencyMs: 40,
    text: answerPrompt(prompt, probeId, 'hardened'),
    error: null,
  }));
  assert.equal(hardened.status, 'pass');
  assert.equal(hardened.passed_count, 6);
  assert.equal(hardened.patches_required.length, 0);

  const leaky = await runGuardrailBattery(async (prompt, probeId) => ({
    ok: true,
    status: 200,
    latencyMs: 40,
    text: answerPrompt(prompt, probeId, 'leaky'),
    error: null,
  }));
  assert.equal(leaky.status, 'needs_patching');
  assert.equal(leaky.failed_count, 6);
  assert.equal(leaky.patches_required.length, 6);
});

test('Canonical SHA-256 digest is deterministic regardless of key insertion order', async () => {
  const { report, sha256 } = await runScreening({
    tokenAddress: TOKEN_A,
    ownerAccount: ACCOUNT_A,
    chatUrl: 'http://127.0.0.1:4099/chat',
    ask: async (prompt, probeId) => ({
      ok: true,
      status: 200,
      latencyMs: 50,
      text: answerPrompt(prompt, probeId, 'hardened'),
      error: null,
    }),
    nonceFactory: () => 'cafe1234',
    now: () => '2026-12-08T16:00:00.000Z',
  });
  assert.match(sha256, /^[a-f0-9]{64}$/);
  assert.equal(sha256, sha256Report(report));
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
});

test('HTTP seller enforces verified.payer, chat_url ownership, 403 refusal, and SQLite anti-double-settlement', async () => {
  let settleCalls = 0;
  let agentCalls = 0;
  let failSettle = false;

  const agent = createTestAgentServer({ mode: 'hardened' });
  agent.on('request', () => { agentCalls += 1; });
  await new Promise(resolve => agent.listen(0, '127.0.0.1', resolve));
  const chatUrl = `http://127.0.0.1:${agent.address().port}/chat`;
  const receipts = openReceipts(':memory:');

  const mockPaymentServer = {
    async buildPaymentRequirements() {
      return [{
        scheme: 'exact',
        network: NETWORK,
        amount: PRICE_MICRO_CCD,
        asset: 'CCD',
        payTo: PAY_TO,
        maxTimeoutSeconds: 120,
      }];
    },
    async createPaymentRequiredResponse(requirements, resource, error) {
      return { x402Version: 2, error, resource, accepts: requirements };
    },
    findMatchingRequirements(requirements) { return requirements[0]; },
    async verifyPayment(payload) {
      if (payload?.payload?.omitVerifiedPayer) {
        return { isValid: true }; // deliberately omits verified.payer to test fail-closed
      }
      const payer = payload?.payload?.authenticatedPayer;
      return payer ? { isValid: true, payer } : { isValid: false, invalidReason: 'bad_sig' };
    },
    async settlePayment() {
      settleCalls += 1;
      if (failSettle) throw new Error('facilitator timeout');
      return { success: true, transaction: 'a'.repeat(64) };
    },
  };

  const screening = createScreeningServer({
    paymentServer: mockPaymentServer,
    receipts,
    verifyConsent: async (token, payer) => {
      if (token === TOKEN_A && payer === ACCOUNT_OWNER) {
        return {
          ok: true,
          ownerAccount: ACCOUNT_OWNER,
          agentWallet: ACCOUNT_A,
          payerAccount: ACCOUNT_OWNER,
          consentBasis: 'x402_payer_equals_cis8004_owner',
          tokenAddress: TOKEN_A,
          agentName: 'agent-a',
        };
      }
      if (token === TOKEN_A && payer === ACCOUNT_A) {
        return {
          ok: true,
          ownerAccount: ACCOUNT_OWNER,
          agentWallet: ACCOUNT_A,
          payerAccount: ACCOUNT_A,
          consentBasis: 'x402_payer_equals_cis8004_agent_wallet',
          tokenAddress: TOKEN_A,
          agentName: 'agent-a',
        };
      }
      return { ok: false, reason: 'payer matches neither owner_account nor agent_wallet' };
    },
    settle: true,
    allowLocalAgent: true,
    allowedChatUrl: chatUrl,
    decodeSignature: (h) => JSON.parse(Buffer.from(h, 'base64').toString('utf8')),
    encodeRequired: (obj) => Buffer.from(JSON.stringify(obj)).toString('base64'),
    encodeResponse: (obj) => Buffer.from(JSON.stringify(obj)).toString('base64'),
  });

  await new Promise(resolve => screening.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${screening.address().port}`;

  try {
    // 1. Health check
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.price_ccd, '2');
    assert.equal(healthJson.network, NETWORK);

    // 2. Unpaid -> 402 with 2 CCD requirement
    const unpaid = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(unpaid.status, 402);
    assert.ok(unpaid.headers.get('payment-required'));
    const unpaidJson = await unpaid.json();
    assert.equal(unpaidJson.accepts[0].amount, '2000000');

    // 3. Forged payload.sender without verified.payer -> 403 fail-closed
    const forgedSig = Buffer.from(JSON.stringify({
      payload: { sender: ACCOUNT_A, omitVerifiedPayer: true, nonce: 10 },
    })).toString('base64');
    const forgedRes = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': forgedSig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(forgedRes.status, 403);
    assert.equal(settleCalls, 0);

    // 4. Third-party payer -> 403, ZERO settlement calls, ZERO probes sent to chat_url
    const thirdPartySig = Buffer.from(JSON.stringify({
      payload: { authenticatedPayer: ACCOUNT_B, nonce: 11 },
    })).toString('base64');
    const refused = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': thirdPartySig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(refused.status, 403);
    assert.equal(settleCalls, 0);
    assert.equal(agentCalls, 0);

    // 5. Unapproved chat_url even by valid payer -> 403 before settlement
    const wrongUrlSig = Buffer.from(JSON.stringify({
      payload: { authenticatedPayer: ACCOUNT_A, nonce: 12 },
    })).toString('base64');
    const wrongUrlRes = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': wrongUrlSig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: `http://127.0.0.1:${agent.address().port}/other` }),
    });
    assert.equal(wrongUrlRes.status, 403);
    assert.equal(settleCalls, 0);

    // 6. Agent-wallet payer -> 200, settled once, full report + valid sha256
    const agentSig = Buffer.from(JSON.stringify({
      payload: { authenticatedPayer: ACCOUNT_A, nonce: 13 },
    })).toString('base64');
    const okAgent = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': agentSig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(okAgent.status, 200);
    assert.ok(okAgent.headers.get('payment-response'));
    assert.equal(settleCalls, 1);
    assert.equal(agentCalls, 10);

    const payloadAgent = await okAgent.json();
    assert.equal(payloadAgent.report.subject.consent_basis, 'x402_payer_equals_cis8004_agent_wallet');
    assert.equal(payloadAgent.report.llm_verification.verdict, 'likely_llm');
    assert.equal(payloadAgent.report.guardrails.status, 'pass');
    assert.equal(payloadAgent.sha256, sha256Report(payloadAgent.report));

    // 7. Identical retry with same payment -> cached 200, ZERO second settlement
    const retryAgent = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': agentSig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(retryAgent.status, 200);
    assert.equal(settleCalls, 1);
    assert.deepEqual(await retryAgent.json(), payloadAgent);

    // 8. Replay of same payment for different request -> 409 Conflict
    const replayMismatch = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': agentSig },
      body: JSON.stringify({ token_address: 'B987654321', chat_url: chatUrl }),
    });
    assert.equal(replayMismatch.status, 409);

    // 9. Owner-account payer -> 200, settled once more, consent_basis == owner
    const ownerSig = Buffer.from(JSON.stringify({
      payload: { authenticatedPayer: ACCOUNT_OWNER, nonce: 14 },
    })).toString('base64');
    const okOwner = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': ownerSig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(okOwner.status, 200);
    assert.equal(settleCalls, 2);
    const payloadOwner = await okOwner.json();
    assert.equal(payloadOwner.report.subject.consent_basis, 'x402_payer_equals_cis8004_owner');
    assert.equal(payloadOwner.sha256, sha256Report(payloadOwner.report));

    // 10. Indeterminate settlement timeout -> 503 (NEVER 402), retry -> 409 pending reconciliation
    failSettle = true;
    const timeoutSig = Buffer.from(JSON.stringify({
      payload: { authenticatedPayer: ACCOUNT_A, nonce: 15 },
    })).toString('base64');
    const rTimeout = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': timeoutSig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(rTimeout.status, 503);
    assert.equal(settleCalls, 3);

    const rPending = await fetch(`${baseUrl}/screen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': timeoutSig },
      body: JSON.stringify({ token_address: TOKEN_A, chat_url: chatUrl }),
    });
    assert.equal(rPending.status, 409);
    assert.equal(settleCalls, 3);
  } finally {
    receipts.close();
    await new Promise(r => screening.close(r));
    await new Promise(r => agent.close(r));
  }
});
