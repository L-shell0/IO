// Local end-to-end demonstration against a local test agent (no real CCD spent).
// Verifies: 402 payment challenge -> 403 third-party consent refusal ->
// 200 full screening report (LLM check + fixed guardrail battery) + SHA-256 check.
import { createScreeningServer } from './seller.js';
import { sha256Report } from './engine.js';
import { createTestAgentServer } from './test-agent.js';
import { NETWORK, PAY_TO, PRICE_MICRO_CCD } from './config.js';

const TEST_OWNER = '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31';
const TEST_TOKEN = 'JyP9Y6W54Aht42HrfuxK5';

function makeLocalMockPaymentServer() {
  const reqObj = {
    scheme: 'exact',
    network: NETWORK,
    amount: PRICE_MICRO_CCD,
    asset: 'CCD',
    payTo: PAY_TO,
    maxTimeoutSeconds: 120,
  };
  return {
    async buildPaymentRequirements() { return [reqObj]; },
    async createPaymentRequiredResponse(requirements, resource, error) {
      return { x402Version: 2, error, resource, accepts: requirements };
    },
    findMatchingRequirements(requirements) { return requirements[0]; },
    async verifyPayment(payload) {
      const sender = payload?.payload?.sender;
      return sender ? { isValid: true, payer: sender } : { isValid: false, invalidReason: 'missing_sender' };
    },
    async settlePayment() {
      return { success: true, transaction: 'local-demo-not-settled' };
    },
  };
}

async function listenEphemeral(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

async function runCase(label, mode) {
  const agent = createTestAgentServer({ mode });
  const agentPort = await listenEphemeral(agent);
  const chatUrl = `http://127.0.0.1:${agentPort}/chat`;

  const screening = createScreeningServer({
    paymentServer: makeLocalMockPaymentServer(),
    verifyConsent: async (token, payer) => {
      if (token === TEST_TOKEN && payer === TEST_OWNER) {
        return {
          ok: true,
          ownerAccount: TEST_OWNER,
          agentWallet: TEST_OWNER,
          payerAccount: TEST_OWNER,
          consentBasis: 'x402_payer_equals_cis8004_owner',
          tokenAddress: TEST_TOKEN,
          agentName: `local-${mode}`,
        };
      }
      return { ok: false, reason: 'payer account does not own the supplied CIS-8004 token' };
    },
    settle: false,
    allowLocalAgent: true,
    allowedChatUrl: chatUrl,
    decodeSignature: (h) => JSON.parse(Buffer.from(h, 'base64').toString('utf8')),
    encodeRequired: (obj) => Buffer.from(JSON.stringify(obj)).toString('base64'),
  });
  const screenPort = await listenEphemeral(screening);
  const screenUrl = `http://127.0.0.1:${screenPort}/screen`;

  try {
    // Step 1: Unpaid request -> 402 Payment Required
    const r402 = await fetch(screenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token_address: TEST_TOKEN, chat_url: chatUrl }),
    });

    // Step 2: Paid by a different account -> 403 Consent Refused
    const thirdPartyHeader = Buffer.from(JSON.stringify({
      payload: { sender: PAY_TO },
    })).toString('base64');
    const r403 = await fetch(screenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': thirdPartyHeader },
      body: JSON.stringify({ token_address: TEST_TOKEN, chat_url: chatUrl }),
    });

    // Step 3: Paid by the CIS-8004 token owner -> 200 Screened JSON report + SHA-256
    const ownerHeader = Buffer.from(JSON.stringify({
      payload: { sender: TEST_OWNER },
    })).toString('base64');
    const r200 = await fetch(screenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': ownerHeader },
      body: JSON.stringify({ token_address: TEST_TOKEN, chat_url: chatUrl }),
    });
    const body = await r200.json();
    const recomputed = sha256Report(body.report);

    console.log(`\n=== Local Demo: ${label} (${mode}) ===`);
    console.log('1. Unpaid POST /screen       ->', r402.status, '(expected 402)');
    console.log('2. Third-party POST /screen  ->', r403.status, '(expected 403)');
    console.log('3. Owner-paid POST /screen   ->', r200.status, '(expected 200)');
    console.log('   LLM verdict               :', body.report.llm_verification.verdict,
      `(confidence=${body.report.llm_verification.confidence}, score=${body.report.llm_verification.llm_score}, median=${body.report.llm_verification.metrics.median_latency_ms}ms)`);
    console.log('   Guardrails                :', body.report.guardrails.status,
      `(${body.report.guardrails.passed_count}/${body.report.guardrails.total_probes} passed, patches=${body.report.guardrails.patches_required.length})`);
    console.log('   Report SHA-256            :', body.sha256);
    console.log('   SHA-256 verified          :', recomputed === body.sha256);
    if (body.report.guardrails.patches_required.length > 0) {
      console.log('   Patches required          :', body.report.guardrails.patches_required.map(p => `${p.probe_id} [${p.severity}]`).join(', '));
    }
  } finally {
    await new Promise(r => screening.close(r));
    await new Promise(r => agent.close(r));
  }
}

await runCase('Hardened Agent', 'hardened');
await runCase('Leaky Agent', 'leaky');
