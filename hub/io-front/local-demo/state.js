// Pure x402 state machine, loopback guard, canonical JSON, and testnet evidence helpers.
// Shared between the browser UI (app.js) and automated Node.js tests.

const TX_HASH_RE = /^[a-f0-9]{64}$/;

export function isLoopbackHost(hostname) {
  const h = String(hostname ?? '').toLowerCase().trim();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function explorerTxUrl(txHash) {
  if (typeof txHash !== 'string' || !TX_HASH_RE.test(txHash)) return null;
  return `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${txHash}`;
}

export function decodeBase64Json(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return null;
  try {
    const raw = typeof atob === 'function'
      ? atob(headerValue.trim())
      : Buffer.from(headerValue.trim(), 'base64').toString('utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function classifyHttpState(status, body) {
  if (status === 402) {
    return {
      state: 'challenge_402',
      pillClass: 'pill-402',
      label: '402 challenge',
      allowRepay: true,
      guidance: 'Sign the sponsored Concordium testnet transfer locally with your agent wallet and resubmit with PAYMENT-SIGNATURE.',
    };
  }
  if (status === 200) {
    const settled = body?.settlement?.success === true || Boolean(body?.settlement?.transaction);
    return {
      state: settled ? 'settled_200' : 'verified_only_200',
      pillClass: 'pill-ok',
      label: settled ? '200 settled' : '200 verified',
      allowRepay: false,
      guidance: settled
        ? 'Payment finalized on Concordium testnet and receipt recorded.'
        : 'Payment signature verified in verify-only mode (SETTLE=0).',
    };
  }
  if (status === 403) {
    return {
      state: 'refused_403',
      pillClass: 'pill-err',
      label: '403 refused',
      allowRepay: false,
      guidance: 'Refused before settlement (consent, payer, or chat_url ownership check failed). No CCD was settled.',
    };
  }
  if (status === 409) {
    return {
      state: 'reconcile_409',
      pillClass: 'pill-warn',
      label: '409 reconcile',
      allowRepay: false,
      guidance: 'Do NOT pay again. Check the existing wallet transaction and reconcile the SQLite receipt first.',
    };
  }
  if (status === 502 || status === 503) {
    return {
      state: 'reconcile_5xx',
      pillClass: 'pill-warn',
      label: `${status} reconcile`,
      allowRepay: false,
      guidance: 'Settlement state may be indeterminate. Do NOT sign a second payment until you verify the wallet nonce on testnet.',
    };
  }
  if (status === 400 || status === 413) {
    return {
      state: 'invalid_400',
      pillClass: 'pill-err',
      label: `${status} invalid`,
      allowRepay: false,
      guidance: 'Fix the request JSON fields before retrying.',
    };
  }
  return {
    state: 'error',
    pillClass: 'pill-err',
    label: status ? `HTTP ${status}` : 'offline',
    allowRepay: false,
    guidance: 'Verify the local store is running on 127.0.0.1.',
  };
}

export const LIVE_TESTNET_EVIDENCE = Object.freeze({
  screening: {
    txHash: 'f45942b0cfa760fcbd2fdea90b6889eb4f0dc5fbee11f82c518ed14156cc96f5',
    amountCcd: '2 CCD',
    network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
    verdict: 'likely_llm',
    confidence: 0.93,
    tasksPassed: '4/4',
    guardrailsPassed: '6/6 pass',
    consentBasis: 'x402_payer_equals_cis8004_owner',
    chatUrlBasis: 'pinned_allowed_chat_url',
    sha256Prefix: '04b44569…',
  },
  onboarding: {
    txHash: '5a4313bb9ea785db520d74b006599f94785f78a82b1170fe8522cb4f4a51a912',
    amountCcd: '1 CCD',
    network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
    status: 'Finalized on Concordium testnet',
    friday: 'FRIDAY (proposed)',
  },
  x402Demo: {
    txHash: 'd55b206c05cea2d64c06401cce882f11e839efef46f77e99340edb64ba3a9979',
    amountCcd: '1 CCD',
  },
});
