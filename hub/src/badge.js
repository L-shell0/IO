// Official badge check. Fails closed: anything other than a clear, matching "valid" is a refusal.
// The badge must also belong to the account being paid (or paying), not merely exist.
import { BADGE_CHECK_BASE, TESTNET_CHAIN } from './constants.js';
import { isTokenAddress } from './settings.js';

export function badgeChecker(fetcher = fetch) {
  return async function check(tokenAddress, account) {
    if (!isTokenAddress(tokenAddress)) return false;
    try {
      const response = await fetcher(`${BADGE_CHECK_BASE}${tokenAddress}?network=testnet`,
        { redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (response.status !== 200) return false;
      const body = await response.json();
      return body?.badge_valid === true
        && body.network === 'testnet'
        && body.token_address === tokenAddress
        && body.expected?.chain === TESTNET_CHAIN
        && body.on_chain?.status === 'Active'
        && body.on_chain?.owner_account === account;
    } catch {
      return false;
    }
  };
}
