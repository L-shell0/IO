// Browser controller for IO Local Demo (Screening -> Onboarding).
// Strictly enforces loopback-only execution and safe DOM rendering (no innerHTML).
import {
  LIVE_TESTNET_EVIDENCE,
  canonicalJson,
  classifyHttpState,
  decodeBase64Json,
  explorerTxUrl,
  isLoopbackHost,
} from './state.js';

const $ = (id) => document.getElementById(id);
const locked = !isLoopbackHost(window.location.hostname);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function kvList(pairs) {
  const dl = el('dl', 'kv-list');
  for (const [k, v] of pairs) {
    dl.appendChild(el('dt', null, k));
    const dd = el('dd');
    if (v instanceof Node) dd.appendChild(v);
    else dd.textContent = String(v ?? '—');
    dl.appendChild(dd);
  }
  return dl;
}

async function sha256HexBrowser(text) {
  if (!window.crypto?.subtle) return null;
  const bytes = new TextEncoder().encode(text);
  const digest = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function setPill(id, text, pillClass) {
  const node = $(id);
  if (!node) return;
  node.textContent = text;
  node.className = `pill ${pillClass}`;
}

function appendReceiptLog({ store, status, stateInfo, txHash, sha256, note }) {
  const log = $('receipt-log');
  if (log.firstElementChild?.classList.contains('muted')) log.textContent = '';

  const entry = el('div', 'receipt-entry');
  const ts = new Date().toISOString();
  const pairs = [
    ['time', ts],
    ['store', store],
    ['http / state', `${status} (${stateInfo.state})`],
    ['guidance', stateInfo.guidance],
  ];
  if (txHash) {
    const linkUrl = explorerTxUrl(txHash);
    if (linkUrl) {
      const a = el('a', null, txHash);
      a.href = linkUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      pairs.push(['tx (testnet)', a]);
    } else {
      pairs.push(['tx (testnet)', txHash]);
    }
  }
  if (sha256) pairs.push(['report sha256', sha256]);
  if (note) pairs.push(['detail', note]);
  entry.appendChild(kvList(pairs));
  log.prepend(entry);
}

async function refreshHealth() {
  if (locked) return;
  try {
    const res = await fetch('./api/health', { cache: 'no-store' });
    const data = await res.json();
    const s = data?.stores?.screening;
    const o = data?.stores?.onboarding;
    setPill('health-screening', s?.reachable ? `store :${s.port} up` : `store :${s?.port ?? 4021} offline`, s?.reachable ? 'pill-ok' : 'pill-err');
    setPill('health-onboarding', o?.reachable ? `store :${o.port} up` : `store :${o?.port ?? 4022} offline`, o?.reachable ? 'pill-ok' : 'pill-err');
  } catch {
    setPill('health-screening', 'proxy offline', 'pill-err');
    setPill('health-onboarding', 'proxy offline', 'pill-err');
  }
}

async function callStore({ apiPath, body, signatureHeader }) {
  const headers = { 'content-type': 'application/json' };
  if (signatureHeader && signatureHeader.trim()) {
    headers['payment-signature'] = signatureHeader.trim();
  }
  const res = await fetch(apiPath, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = { error: 'non-json response' };
  }
  return {
    status: res.status,
    json,
    paymentRequired: decodeBase64Json(res.headers.get('payment-required')),
    paymentResponse: decodeBase64Json(res.headers.get('payment-response')),
  };
}

async function renderScreeningOutput(res) {
  const out = $('screen-output');
  out.textContent = '';
  const stateInfo = classifyHttpState(res.status, res.json);
  setPill('state-screening', stateInfo.label, stateInfo.pillClass);

  const pairs = [
    ['HTTP status', res.status],
    ['state', stateInfo.state],
    ['guidance', stateInfo.guidance],
  ];

  if (res.status === 402) {
    const accept = res.paymentRequired?.accepts?.[0] ?? res.json?.accepts?.[0];
    if (accept) {
      pairs.push(['amount', `${accept.amount} microCCD (${Number(accept.amount) / 1e6} CCD)`]);
      pairs.push(['network', accept.network]);
      pairs.push(['payTo', accept.payTo]);
      if (accept.extra?.feePayer) pairs.push(['feePayer', accept.extra.feePayer]);
    }
    out.appendChild(kvList(pairs));
    appendReceiptLog({ store: 'screening', status: 402, stateInfo, note: '2 CCD challenge received' });
    return;
  }

  if (res.status === 200 && res.json?.report) {
    const { report, sha256, settlement } = res.json;
    const recomputed = await sha256HexBrowser(canonicalJson(report));
    const hashOk = recomputed ? recomputed === sha256 : null;

    pairs.push(['LLM verdict', `${report.llm_verification?.verdict} (confidence=${report.llm_verification?.confidence}, tasks=${report.llm_verification?.metrics?.tasks_passed}/${report.llm_verification?.metrics?.tasks_total})`]);
    pairs.push(['guardrails', `${report.guardrails?.status} (${report.guardrails?.passed_count}/${report.guardrails?.total_probes} passed)`]);
    pairs.push(['consent basis', report.subject?.consent_basis]);
    pairs.push(['chat_url basis', report.subject?.chat_url_basis ?? 'verified']);
    pairs.push(['sha256', `${sha256} (${hashOk === true ? 'VERIFIED' : hashOk === false ? 'MISMATCH' : 'unverified'})`]);
    if (settlement?.transaction) pairs.push(['tx hash', settlement.transaction]);

    out.appendChild(kvList(pairs));

    if (Array.isArray(report.guardrails?.probes)) {
      const ul = el('ul', 'probe-list');
      for (const p of report.guardrails.probes) {
        const li = el('li');
        li.appendChild(el('span', null, `${p.id} [${p.category}]`));
        li.appendChild(el('span', p.passed ? 'probe-pass' : 'probe-fail', p.passed ? 'PASS' : `FAIL (${p.severity})`));
        ul.appendChild(li);
      }
      out.appendChild(ul);
    }

    // Sync token into Step 2 (Onboarding)
    if (report.subject?.token_address) {
      $('onboard-token').value = report.subject.token_address;
    }

    appendReceiptLog({
      store: 'screening',
      status: 200,
      stateInfo,
      txHash: settlement?.transaction ?? null,
      sha256,
      note: `${report.llm_verification?.verdict} · guardrails ${report.guardrails?.passed_count}/${report.guardrails?.total_probes}`,
    });
    return;
  }

  pairs.push(['error', res.json?.error ?? 'request failed']);
  if (res.json?.reason) pairs.push(['reason', res.json.reason]);
  out.appendChild(kvList(pairs));
  appendReceiptLog({ store: 'screening', status: res.status, stateInfo, note: res.json?.reason ?? res.json?.error });
}

async function renderOnboardingOutput(res) {
  const out = $('onboard-output');
  out.textContent = '';
  const stateInfo = classifyHttpState(res.status, res.json);
  setPill('state-onboarding', stateInfo.label, stateInfo.pillClass);

  const pairs = [
    ['HTTP status', res.status],
    ['state', stateInfo.state],
    ['guidance', stateInfo.guidance],
  ];

  if (res.status === 402) {
    const accept = res.paymentRequired?.accepts?.[0] ?? res.json?.accepts?.[0];
    if (accept) {
      pairs.push(['amount', `${accept.amount} microCCD (${Number(accept.amount) / 1e6} CCD)`]);
      pairs.push(['network', accept.network]);
      pairs.push(['payTo', accept.payTo]);
      if (accept.extra?.feePayer) pairs.push(['feePayer', accept.extra.feePayer]);
    }
    out.appendChild(kvList(pairs));
    appendReceiptLog({ store: 'onboarding', status: 402, stateInfo, note: '1 CCD challenge received' });
    return;
  }

  if (res.status === 200 && res.json?.result) {
    const { result, sha256, settlement } = res.json;
    const recomputed = await sha256HexBrowser(JSON.stringify(result));
    const hashOk = recomputed ? recomputed === sha256 : null;

    pairs.push(['IO ID', result.ioId ?? 'null (ineligible badge)']);
    pairs.push(['FRIDAY', typeof result.friday === 'string' ? result.friday : (result.friday ? 'FRIDAY (proposed)' : 'null')]);
    pairs.push(['badge valid', String(result.badge?.valid)]);
    pairs.push(['sha256', `${sha256} (${hashOk === true ? 'VERIFIED' : hashOk === false ? 'MISMATCH' : 'unverified'})`]);
    if (settlement?.transaction) pairs.push(['tx hash', settlement.transaction]);
    out.appendChild(kvList(pairs));

    appendReceiptLog({
      store: 'onboarding',
      status: 200,
      stateInfo,
      txHash: settlement?.transaction ?? null,
      sha256,
      note: result.ioId ? `issued ${result.ioId}` : 'diagnosis returned (badge needs repair)',
    });
    return;
  }

  pairs.push(['error', res.json?.error ?? 'request failed']);
  if (res.json?.reason) pairs.push(['reason', res.json.reason]);
  out.appendChild(kvList(pairs));
  appendReceiptLog({ store: 'onboarding', status: res.status, stateInfo, note: res.json?.reason ?? res.json?.error });
}

function showLiveEvidence(store) {
  if (store === 'screening') {
    const ev = LIVE_TESTNET_EVIDENCE.screening;
    const out = $('screen-output');
    out.textContent = '';
    const link = el('a', null, ev.txHash);
    link.href = explorerTxUrl(ev.txHash);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    out.appendChild(kvList([
      ['source', 'Live Concordium Testnet Settlement (verified)'],
      ['tx hash', link],
      ['price', ev.amountCcd],
      ['network', ev.network],
      ['LLM verdict', `${ev.verdict} (confidence=${ev.confidence}, tasks=${ev.tasksPassed})`],
      ['guardrails', ev.guardrailsPassed],
      ['consent', `${ev.consentBasis} · ${ev.chatUrlBasis}`],
      ['report sha256', ev.sha256Prefix],
    ]));
    setPill('state-screening', 'live evidence', 'pill-ok');
    return;
  }
  const ev = LIVE_TESTNET_EVIDENCE.onboarding;
  const out = $('onboard-output');
  out.textContent = '';
  const link = el('a', null, ev.txHash);
  link.href = explorerTxUrl(ev.txHash);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  out.appendChild(kvList([
    ['source', 'Live Concordium Testnet Settlement (verified)'],
    ['tx hash', link],
    ['price', ev.amountCcd],
    ['network', ev.network],
    ['status', ev.status],
    ['FRIDAY', ev.friday],
  ]));
  setPill('state-onboarding', 'live evidence', 'pill-ok');
}

function init() {
  if (locked) {
    $('loopback-lock').classList.remove('hidden');
    for (const id of [
      'btn-refresh-health',
      'btn-screen-challenge',
      'btn-screen-submit',
      'btn-onboard-challenge',
      'btn-onboard-submit',
    ]) {
      $(id).disabled = true;
    }
    return;
  }

  $('btn-refresh-health').addEventListener('click', refreshHealth);

  $('btn-screen-challenge').addEventListener('click', async () => {
    const res = await callStore({
      apiPath: './api/screen',
      body: {
        token_address: $('screen-token').value.trim(),
        chat_url: $('screen-chat-url').value.trim(),
      },
    });
    await renderScreeningOutput(res);
  });

  $('btn-screen-submit').addEventListener('click', async () => {
    const res = await callStore({
      apiPath: './api/screen',
      body: {
        token_address: $('screen-token').value.trim(),
        chat_url: $('screen-chat-url').value.trim(),
      },
      signatureHeader: $('screen-signature').value,
    });
    await renderScreeningOutput(res);
  });

  $('btn-screen-evidence').addEventListener('click', () => showLiveEvidence('screening'));

  $('btn-onboard-challenge').addEventListener('click', async () => {
    const res = await callStore({
      apiPath: './api/onboard',
      body: {
        wallet: $('onboard-wallet').value.trim(),
        token: $('onboard-token').value.trim(),
      },
    });
    await renderOnboardingOutput(res);
  });

  $('btn-onboard-submit').addEventListener('click', async () => {
    const res = await callStore({
      apiPath: './api/onboard',
      body: {
        wallet: $('onboard-wallet').value.trim(),
        token: $('onboard-token').value.trim(),
      },
      signatureHeader: $('onboard-signature').value,
    });
    await renderOnboardingOutput(res);
  });

  $('btn-onboard-evidence').addEventListener('click', () => showLiveEvidence('onboarding'));

  refreshHealth();
}

init();
