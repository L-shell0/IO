// Fixed values. Deliberately not configurable.
export const TESTNET_GENESIS_PREFIX = '4221332d34e1694168c2a0c0b3fd0f27';
export const TESTNET_CHAIN = `ccd:${TESTNET_GENESIS_PREFIX}`;
export const BADGE_CHECK_BASE = 'https://agent-registry-mcp.concordium.com/v1/badge-check/';
export const ASSETS = Object.freeze({
  CCD: Object.freeze({ decimals: 6, token: null }),
  EUDemo: Object.freeze({ decimals: 6, token: 'EUDemo' }),
});
export const DEFAULT_DATA_DIR = '/var/lib/agent-payment-hub';
export const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
export const REASON_MAX = 280;
