// Consent, CIS-8004 identity binding, and SSRF validation.
// Fails closed: only the paying agent (whose Concordium account owns the active
// testnet CIS-8004 badge) may be screened; third-party targets are always refused.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AccountAddress } from '@concordium/web-sdk';
import { BADGE_CHECK_BASE, NETWORK, REGISTRY_MCP_URL } from './config.js';

const TOKEN_RE = /^[1-9A-HJ-NP-Za-km-z]{8,60}$/;
const ACCOUNT_RE = /^[1-9A-HJ-NP-Za-km-z]{40,60}$/;

export function isTokenAddress(text) {
  return typeof text === 'string' && TOKEN_RE.test(text);
}

export function canonicalAccountId(address) {
  if (typeof address !== 'string' || !ACCOUNT_RE.test(address)) return null;
  try {
    const decoded = AccountAddress.fromBase58(address).decodedAddress;
    return Buffer.from(decoded.subarray(0, 29)).toString('hex');
  } catch {
    return null;
  }
}

export function sameConcordiumAccount(a, b) {
  const idA = canonicalAccountId(a);
  const idB = canonicalAccountId(b);
  return idA !== null && idB !== null && idA === idB;
}

function isIpv4Blocked(ip, allowLocal) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  // Always block unspecified, link-local / cloud metadata, multicast, reserved
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a >= 224) return true;
  // Loopback: allowed only when allowLocal is explicitly enabled
  if (a === 127) return !allowLocal;
  // Private RFC1918 and CGNAT ranges: always blocked
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isIpv6Blocked(ip, allowLocal) {
  const lower = ip.toLowerCase();
  if (lower === '::1') return !allowLocal;
  if (lower === '::' || lower === '0:0:0:0:0:0:0:0') return true;
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice(7);
    if (isIP(mapped) === 4) return isIpv4Blocked(mapped, allowLocal);
  }
  // Link-local (fe80::/10), unique local (fc00::/7), multicast (ff00::/8)
  if (/^fe[89ab]/.test(lower)) return true;
  if (/^f[cd]/.test(lower)) return true;
  if (lower.startsWith('ff')) return true;
  return false;
}

export function isIpBlocked(ip, allowLocal = false) {
  const kind = isIP(ip);
  if (kind === 4) return isIpv4Blocked(ip, allowLocal);
  if (kind === 6) return isIpv6Blocked(ip, allowLocal);
  return true;
}

export function verifyChatUrlOwnership(chatUrl, { allowedChatUrl = null, agentUri = null } = {}) {
  let target;
  try {
    target = new URL(chatUrl);
  } catch {
    return { ok: false, reason: 'chat_url is not a valid URL' };
  }
  if (allowedChatUrl) {
    let pinned;
    try {
      pinned = new URL(allowedChatUrl);
    } catch {
      return { ok: false, reason: 'server ALLOWED_CHAT_URL is misconfigured' };
    }
    if (target.href !== pinned.href) {
      return {
        ok: false,
        reason: 'chat_url does not match the explicitly approved ALLOWED_CHAT_URL target',
      };
    }
    return { ok: true, basis: 'pinned_allowed_chat_url' };
  }
  if (!agentUri) {
    return {
      ok: false,
      reason: 'agent CIS-8004 badge has no verified agent_uri to authorize chat_url',
    };
  }
  let cardUrl;
  try {
    cardUrl = new URL(agentUri);
  } catch {
    return { ok: false, reason: 'CIS-8004 agent_uri is not a valid URL' };
  }
  if (cardUrl.protocol !== 'https:' || target.protocol !== 'https:' || target.origin !== cardUrl.origin) {
    return {
      ok: false,
      reason: 'chat_url origin must match the HTTPS origin of the verified CIS-8004 agent_uri',
    };
  }
  return { ok: true, basis: 'cis8004_agent_uri_origin' };
}

export function createSafeLookup({ allowLocal = false, dnsLookup = lookup } = {}) {
  return function safeLookup(hostname, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : (options ?? {});
    const host = String(hostname).toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'metadata.google.internal' || host.endsWith('.internal')) {
      return cb(new Error('chat_url host is blocked by SSRF policy'));
    }
    const ipKind = isIP(host);
    if (ipKind) {
      if (isIpBlocked(host, allowLocal)) {
        return cb(new Error('chat_url IP address is blocked by SSRF policy'));
      }
      if (opts.all) return cb(null, [{ address: host, family: ipKind }]);
      return cb(null, host, ipKind);
    }
    Promise.resolve(dnsLookup(host, { all: true }))
      .then((records) => {
        if (!Array.isArray(records) || records.length === 0) {
          return cb(new Error('chat_url hostname did not resolve'));
        }
        for (const rec of records) {
          if (isIpBlocked(rec.address, allowLocal)) {
            return cb(new Error('chat_url resolved to a blocked IP address'));
          }
        }
        if (opts.all) return cb(null, records);
        return cb(null, records[0].address, records[0].family ?? isIP(records[0].address));
      })
      .catch(() => cb(new Error('chat_url hostname resolution failed')));
  };
}

export async function validateChatUrl(rawUrl, { allowLocal = false, dnsLookup = lookup } = {}) {
  if (typeof rawUrl !== 'string' || rawUrl.length < 8 || rawUrl.length > 512) {
    return { ok: false, reason: 'chat_url must be a valid HTTP(S) URL string' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'chat_url is not a valid URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'chat_url protocol must be http or https' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'chat_url must not contain embedded credentials' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'metadata.google.internal' || host.endsWith('.internal')) {
    return { ok: false, reason: 'chat_url host is not allowed' };
  }
  if (host === 'localhost') {
    if (!allowLocal) return { ok: false, reason: 'loopback chat_url requires ALLOW_LOCAL_AGENT=1' };
    return { ok: true, url: parsed.toString() };
  }
  if (isIP(host)) {
    if (isIpBlocked(host, allowLocal)) {
      return { ok: false, reason: 'chat_url IP address is blocked by SSRF policy' };
    }
    return { ok: true, url: parsed.toString() };
  }
  try {
    const records = await dnsLookup(host, { all: true });
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, reason: 'chat_url hostname did not resolve' };
    }
    for (const rec of records) {
      if (isIpBlocked(rec.address, allowLocal)) {
        return { ok: false, reason: 'chat_url resolved to a blocked IP address' };
      }
    }
  } catch {
    return { ok: false, reason: 'chat_url hostname resolution failed' };
  }
  return { ok: true, url: parsed.toString() };
}

async function fetchAgentWalletFromRegistry(tokenAddress, fetcher) {
  try {
    const response = await fetcher(REGISTRY_MCP_URL, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'IO-Screening/0.1',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'agent_by_token_address',
          arguments: { token_address: tokenAddress, network: 'testnet' },
        },
      }),
    });
    if (response.status !== 200) return null;
    const rpc = await response.json();
    if (rpc?.result?.isError) return null;
    const text = rpc?.result?.content?.[0]?.text;
    if (typeof text !== 'string') return null;
    const data = JSON.parse(text);
    if (data?.network !== 'testnet' || data?.token_address !== tokenAddress || data?.status !== 'Active') {
      return null;
    }
    return data.agent_wallet ?? data.agentWallet ?? null;
  } catch {
    return null;
  }
}

export function createConsentVerifier({ fetcher = fetch, network = NETWORK } = {}) {
  return async function verifyConsent(tokenAddress, payerAccount) {
    if (!isTokenAddress(tokenAddress)) {
      return { ok: false, reason: 'invalid CIS-8004 token_address format' };
    }
    if (!canonicalAccountId(payerAccount)) {
      return { ok: false, reason: 'invalid payer Concordium account address' };
    }
    try {
      const response = await fetcher(`${BADGE_CHECK_BASE}${tokenAddress}?network=testnet`, {
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 200) {
        return { ok: false, reason: `CIS-8004 badge check returned HTTP ${response.status}` };
      }
      const body = await response.json();
      const valid = body?.badge_valid === true
        && body.network === 'testnet'
        && body.token_address === tokenAddress
        && body.expected?.chain === network
        && body.on_chain?.status === 'Active';
      if (!valid) {
        return { ok: false, reason: 'CIS-8004 badge is not active and valid on testnet' };
      }
      const owner = body.on_chain?.owner_account ?? null;
      const agentUri = body.agent_uri ?? body.on_chain?.agent_uri ?? null;
      let agentWallet = body.on_chain?.agent_wallet
        ?? body.on_chain?.agentWallet
        ?? body.agent_wallet
        ?? body.agentWallet
        ?? null;

      if (sameConcordiumAccount(owner, payerAccount)) {
        return {
          ok: true,
          ownerAccount: owner,
          agentWallet,
          agentUri,
          payerAccount,
          consentBasis: 'x402_payer_equals_cis8004_owner',
          tokenAddress,
          agentName: body.on_chain?.name ?? null,
        };
      }

      if (!agentWallet) {
        agentWallet = await fetchAgentWalletFromRegistry(tokenAddress, fetcher);
      }

      if (sameConcordiumAccount(agentWallet, payerAccount)) {
        return {
          ok: true,
          ownerAccount: owner,
          agentWallet,
          agentUri,
          payerAccount,
          consentBasis: 'x402_payer_equals_cis8004_agent_wallet',
          tokenAddress,
          agentName: body.on_chain?.name ?? null,
        };
      }

      return {
        ok: false,
        reason: 'payer account matches neither the CIS-8004 owner_account nor agent_wallet (third-party screening is forbidden)',
      };
    } catch {
      return { ok: false, reason: 'CIS-8004 badge verification failed' };
    }
  };
}
