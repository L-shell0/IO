// Agent-written text is only ever placed with textContent.
const operator = location.hash.slice(1);
const $ = (id) => document.getElementById(id);
const say = (text) => { $('message').textContent = text; };

async function api(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-operator': operator, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

const units = (amount, decimals) => {
  const text = amount.padStart(decimals + 1, '0');
  return `${text.slice(0, -decimals)}.${text.slice(-decimals)}`;
};

async function wallet() {
  for (let i = 0; i < 30 && !window.concordium; i += 1) await new Promise((r) => setTimeout(r, 100));
  if (!window.concordium) throw new Error('Browser Wallet not found on this page.');
  return window.concordium;
}

async function sign(claim, treasury) {
  const w = await wallet();
  const accounts = await w.requestAccounts();
  const chain = await w.getSelectedChain();
  if (!chain || !chain.startsWith('4221332d34e1694168c2a0c0b3fd0f27')) throw new Error('The wallet is not on testnet.');
  if (!accounts.includes(treasury) || (await w.getMostRecentlySelectedAccount()) !== treasury) throw new Error('Select the treasury account in the wallet.');
  const job = await api(`/api/claims/${claim.id}/prepare`, {});
  let txHash;
  try {
    if (job.sender !== treasury) throw new Error('the treasury changed; reload the page');
    say(`In the wallet window, check: ${units(job.amount, job.decimals)} ${job.asset} to ${job.recipient}`);
    txHash = await w.sendTransaction(...WalletPayload.walletArgs(job));
  } catch (error) {
    await api(`/api/claims/${claim.id}/wallet-error`, { message: String((error && error.message) || error) });
    throw error;
  }
  try {
    await api(`/api/claims/${claim.id}/submitted`, { txHash });
  } catch (error) {
    throw new Error(`SENT, but not recorded: ${error.message}\nTransaction ${txHash}\nRecord it with: review.js tx ${claim.id} ${txHash}`);
  }
  say(`Sent: ${txHash}\nUse "check finalization" in a little while.`);
}

function button(label, action) {
  const element = document.createElement('button');
  element.textContent = label;
  element.onclick = async () => {
    element.disabled = true;
    say('');
    try {
      await action();
    } catch (error) {
      say(String((error && error.message) || error));
    }
    await show();
  };
  return element;
}

async function show() {
  const { treasury, claims } = await api('/api/claims');
  $('treasury').textContent = `treasury: ${treasury}`;
  $('claims').replaceChildren(...claims.slice().reverse().map((c) => {
    const card = document.createElement('article');
    const text = document.createElement('pre');
    text.textContent = [
      `${c.status.toUpperCase()}  ${c.alias}  ${units(c.amount, 6)} ${c.asset}`,
      `pay to    ${c.account}`,
      `title     ${c.title}   (written by the agent)`,
      `evidence  ${c.evidenceKind}: ${c.evidenceRef}`,
      `sha256    ${c.evidenceSha256}`,
      `memo      claim:${c.claimHash}`,
      c.txHash ? `tx        ${c.txHash}` : '',
      c.why,
    ].filter(Boolean).join('\n');
    card.append(text);
    const post = (action, body = {}) => () => api(`/api/claims/${c.id}/${action}`, body);
    const release = () => (confirm('Have you checked the wallet history? Releasing allows this claim to be paid again.') ? post('release')() : null);
    if (c.status === 'pending') {
      card.append(button('approve', post('approve', { expected: { account: c.account, asset: c.asset, amount: c.amount, claimHash: c.claimHash } })));
    }
    if (c.status === 'pending' || c.status === 'approved') card.append(button('reject', post('reject')));
    if (c.status === 'approved') card.append(button('sign in wallet', () => sign(c, treasury)));
    if (c.status === 'submitted') {
      card.append(button('check finalization', async () => {
        const result = await post('confirm')();
        if (result.chain) say(`Not final yet: ${result.chain}`);
      }));
    }
    if (c.status === 'signing' || c.status === 'mismatch') {
      card.append(button('enter transaction hash', async () => {
        const txHash = prompt('Transaction hash from the wallet history');
        if (txHash) await post('submitted', { txHash: txHash.trim() })();
      }), button('release', release));
    }
    return card;
  }));
}

show().catch((error) => say(`${error.message}\nOpen the exact address printed by "review.js serve".`));
