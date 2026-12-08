import { createHash } from 'node:crypto';
import { BADGE_CHECK_BASE, TESTNET_CHAIN } from '../../src/constants.js';

const CHECK_REMEDIATIONS = {
  on_chain_agent_found: 'Register the agent in the Concordium testnet CIS-8004 registry.',
  status_active: 'Set the on-chain agent status to Active.',
  has_agent_uri: 'Set the agent URI to the public card JSON.',
  card_fetched: 'Serve the card JSON at the agent URI over public HTTPS.',
  hash_matches_on_chain: 'Update the registry hash to match the exact bytes of the published card.',
  badge_present: 'Include the Concordium badge in the card.',
  badge_well_formed: 'Correct the fields and types in the badge.',
  token_address_matches: 'Use the registered token address in the badge.',
  owner_matches: 'Match the badge owner to the current on-chain owner.',
  contracts_match: 'Use the Concordium testnet registry and badge contracts.',
  verify_present: 'Add the badge verification instructions.',
  extension_conformant: 'Use the official Concordium badge extension schema.',
  verification_present: 'Add the badge verification details.',
  verify_url_matches: 'Point the verification URL to the official verifier for this token.',
};

export const sha256 = value => createHash('sha256').update(value).digest('hex');

const FRIDAY = Object.freeze({
  name: 'FRIDAY (proposed)',
  status: 'planned for mainnet',
  description: 'A proposed communication service for agents in IO.',
});

export async function buildProfile({ wallet, token }, { facilitatorUrl, fetcher = fetch }) {
  // The official verifier fetches the registered card and checks its bytes.
  // Both lookups stay on the registry origin, without fetching arbitrary card URLs.
  const verifyUrl = new URL(token, BADGE_CHECK_BASE);
  verifyUrl.searchParams.set('network', 'testnet');
  const response = await fetcher(verifyUrl, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('registry unavailable');
  const badge = await response.json();
  if (badge.network !== 'testnet' || badge.token_address !== token || badge.expected?.chain !== TESTNET_CHAIN
      || typeof badge.badge_valid !== 'boolean' || !badge.checks) {
    throw new Error('unexpected registry response');
  }

  const ownerMatches = badge.on_chain?.owner_account === wallet;
  let agentWalletMatches = false;
  const active = badge.on_chain?.status === 'Active';
  if (!ownerMatches && badge.badge_valid && active) {
    const walletUrl = new URL(`/v1/get-badge-JSON/${token}`, verifyUrl);
    walletUrl.search = verifyUrl.search;
    const response = await fetcher(walletUrl, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error('registry wallet lookup unavailable');
    const record = await response.json();
    if (record.network !== 'testnet' || record.token_address !== token || record.status !== 'Active'
        || record.owner_account !== badge.on_chain.owner_account || record.agent_uri !== badge.agent_uri) {
      throw new Error('inconsistent registry wallet record');
    }
    agentWalletMatches = record.agent_wallet === wallet;
  }
  const missing = Object.entries(CHECK_REMEDIATIONS)
    .filter(([check]) => badge.checks[check] === false)
    .map(([check, action]) => ({ check, action }));
  const walletMatches = ownerMatches || agentWalletMatches;
  if (!walletMatches) missing.push({ check: 'wallet_binding', action: 'Use the owner or payment wallet registered on chain for this token.' });
  if (!badge.badge_valid && missing.length === 0) {
    missing.push({ check: 'badge_valid', action: 'Review the validation report at verifyUrl.' });
  }
  const eligible = badge.badge_valid && walletMatches && active;
  const ioId = eligible ? `io:testnet:${sha256(JSON.stringify([TESTNET_CHAIN, token, wallet]))}` : null;
  return {
    wallet,
    token,
    card: {
      url: badge.agent_uri ?? null,
      sha256: badge.card_sha256 ?? null,
      httpStatus: badge.http_status ?? null,
    },
    badge: { valid: badge.badge_valid, ownerMatches, agentWalletMatches, verifyUrl: verifyUrl.href, missing },
    x402: {
      version: 2,
      network: TESTNET_CHAIN,
      scheme: 'exact',
      asset: 'CCD',
      decimals: 6,
      buyer: { account: wallet, signer: 'local' },
      seller: { payTo: wallet, facilitatorUrl, priceUnit: 'microCCD' },
    },
    ioId,
    friday: ioId ? FRIDAY : null,
  };
}
