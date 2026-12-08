import { explorerTxUrl, renderStore } from './store-ux.js';

const labels = { live: 'Live on testnet', undecided: 'To be defined', 'coming-soon': 'Coming next', 'on-map': 'On the map' };
const order = ['screening', 'onboarding', 'audit', 'atelier', 'linder', 'mal', 'memory', 'diary'];
const grid = document.querySelector('#store-grid');
const panel = document.querySelector('#store-panel');
const notice = document.querySelector('#map-notice');
let scene;
let current;
const buttons = new Map();

function node(tag, text) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
}

function selectStore(id, market) {
  const store = market.stores.find(item => item.id === id);
  if (!store || id === current) return;
  current = id;
  for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(id === key));
  scene?.select(id);
  renderStore(panel, store, market);
}

async function initialize() {
  const response = await fetch(new URL('../data/market.json', import.meta.url));
  if (!response.ok) throw new Error('Market data unavailable');
  const market = await response.json();
  if (market.stores.map(item => item.id).join(',') !== order.join(',')) throw new Error('Invalid store order');

  for (const store of market.stores) {
    const button = node('button');
    button.className = 'store-button';
    button.type = 'button';
    button.setAttribute('aria-controls', 'store-panel');
    const state = node('small', labels[store.status]);
    state.dataset.status = store.status;
    button.append(node('strong', store.name), node('small', store.agent), state);
    button.addEventListener('click', event => {
      selectStore(store.id, market);
      if (event.detail && matchMedia('(max-width: 800px)').matches) panel.scrollIntoView({ block: 'nearest' });
    });
    buttons.set(store.id, button);
    grid.append(button);
  }
  const currencyList = document.querySelector('#currency-list');
  for (const currency of market.currencies) {
    const entry = node('li');
    entry.append(node('strong', currency.name || currency.symbol),
      node('p', currency.status === 'coming-soon' ? 'Coming next' : currency.description));
    currencyList.append(entry);
  }
  const demoUrl = explorerTxUrl(market.demoTxHash, market.explorerTxBase);
  if (demoUrl) {
    const link = document.querySelector('#demo-receipt a');
    link.href = demoUrl;
    link.parentElement.hidden = false;
  }
  if (market.mainnet?.description) {
    document.querySelector('#mainnet').hidden = false;
    document.querySelector('#mainnet-copy').textContent = market.mainnet.description;
  }
  selectStore('screening', market);

  try {
    const { mountScene } = await import('./scene.js');
    scene = mountScene({
      canvas: document.querySelector('#world'),
      pins: document.querySelector('#pins'),
      controls: document.querySelector('#map-controls'),
      stores: market.stores,
      onSelectStore: id => selectStore(id, market),
    });
    scene.select(current);
  } catch {
    notice.hidden = false;
  }
}

initialize().catch(() => { document.querySelector('#directory-error').hidden = false; });
