// Read-only Store UX renderer for IO Public Map.
// Strictly static: makes ZERO network calls (no fetch, no XHR, no WebSocket).
// Only builds safe DOM nodes via textContent (never innerHTML) and optional
// public Concordium testnet explorer links for valid 64-hex transaction hashes.

const TX_HASH_RE = /^[a-f0-9]{64}$/;
const DEFAULT_EXPLORER_BASE = 'https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=';

export const STATUS_LABELS = Object.freeze({
  live: 'LIVE · TESTNET',
  'coming-soon': 'COMING SOON',
  'on-map': 'ON MAP',
  undecided: 'TBD',
});

export function explorerTxUrl(txHash, base = DEFAULT_EXPLORER_BASE) {
  if (typeof txHash !== 'string' || !TX_HASH_RE.test(txHash)) return null;
  return `${base}${txHash}`;
}

function makeEl(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function addKvRow(doc, dl, label, value) {
  dl.appendChild(makeEl(doc, 'dt', null, label));
  const dd = makeEl(doc, 'dd');
  if (value && typeof value === 'object' && typeof value.nodeType === 'number') {
    dd.appendChild(value);
  } else {
    dd.textContent = String(value ?? '—');
  }
  dl.appendChild(dd);
}

/**
 * Renders a read-only store detail panel inside `panel`.
 * Called by public-map's `main.js` when a store is selected in the 3D scene.
 *
 * @param {HTMLElement} panel  Target container element
 * @param {object} store       Selected store object from market.json
 * @param {object} market      Full static market.json payload
 */
export function renderStore(panel, store, market) {
  if (!panel || !store) return;
  const doc = panel.ownerDocument ?? document;
  panel.textContent = '';

  const root = makeEl(doc, 'div', 'store-ux');
  if (store.accent) {
    root.style.setProperty('--store-accent', String(store.accent));
  }

  // Header
  const header = makeEl(doc, 'div', 'store-ux-header');
  const titleWrap = makeEl(doc, 'div');
  titleWrap.appendChild(makeEl(doc, 'span', 'store-ux-agent', store.agent ?? 'IO'));
  titleWrap.appendChild(makeEl(doc, 'h2', 'store-ux-title', store.name ?? store.id));
  header.appendChild(titleWrap);

  const statusKey = STATUS_LABELS[store.status] ? store.status : 'undecided';
  const badge = makeEl(doc, 'span', `store-ux-badge store-ux-badge--${statusKey}`, STATUS_LABELS[statusKey]);
  header.appendChild(badge);
  root.appendChild(header);

  // Description
  if (store.description) {
    root.appendChild(makeEl(doc, 'p', 'store-ux-desc', store.description));
  }

  // Key facts (read-only)
  const dl = makeEl(doc, 'dl', 'store-ux-kv');
  if (store.status === 'live') addKvRow(doc, dl, 'protocol', 'x402 v2');
  if (typeof store.priceCcd === 'number') {
    addKvRow(doc, dl, 'price', `${store.priceCcd} CCD`);
  }

  const explorerBase = market?.explorerTxBase ?? DEFAULT_EXPLORER_BASE;
  const txUrl = explorerTxUrl(store.txHash, explorerBase);
  if (txUrl) {
    const link = makeEl(doc, 'a', 'store-ux-link', 'View on CCDScan');
    link.href = txUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    addKvRow(doc, dl, 'live tx', link);
  } else if (store.txHashNote) {
    addKvRow(doc, dl, 'live tx', store.txHashNote);
  }

  if (store.evidence?.verdict) {
    addKvRow(doc, dl, 'sample result', `${store.evidence.verdict} (${store.evidence.confidence}) · ${store.evidence.guardrails}`);
  }
  if (store.evidence?.friday) {
    addKvRow(doc, dl, 'companion', store.evidence.friday);
  }

  if (dl.children.length) root.appendChild(dl);

  panel.appendChild(root);
}
