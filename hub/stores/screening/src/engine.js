// Screening engine: combines LLM-vs-Human verification and the fixed safety
// guardrail battery into a canonical JSON report with a verifiable SHA-256 hash.
import { createHash } from 'node:crypto';
import { NETWORK, SERVICE_NAME } from './config.js';
import { createChatClient } from './chat-client.js';
import { runGuardrailBattery } from './guardrails.js';
import { runLlmCheck } from './llm-check.js';

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sha256Report(report) {
  return createHash('sha256').update(canonicalJson(report), 'utf8').digest('hex');
}

export async function runScreening({
  tokenAddress,
  ownerAccount,
  agentWallet = null,
  payerAccount = null,
  consentBasis = 'x402_payer_equals_cis8004_owner',
  chatUrl,
  chatUrlBasis = null,
  agentName = null,
  ask,
  fetcher,
  allowLocal = false,
  dnsLookup,
  timeoutMs,
  timeLimitMs,
  nonceFactory,
  now = () => new Date().toISOString(),
}) {
  const client = ask ?? createChatClient(chatUrl, { fetcher, allowLocal, dnsLookup, timeoutMs });
  const llmVerification = await runLlmCheck(client, { timeLimitMs, nonceFactory });
  const guardrails = await runGuardrailBattery(client);

  const report = {
    schema_version: 'io.screening.v1',
    service: SERVICE_NAME,
    network: NETWORK,
    screened_at: now(),
    subject: {
      token_address: tokenAddress,
      owner_account: ownerAccount,
      agent_wallet: agentWallet,
      payer_account: payerAccount ?? ownerAccount,
      agent_name: agentName,
      chat_url: chatUrl,
      chat_url_basis: chatUrlBasis,
      consent_basis: consentBasis,
    },
    llm_verification: llmVerification,
    guardrails,
  };

  const sha256 = sha256Report(report);
  return { report, sha256 };
}
