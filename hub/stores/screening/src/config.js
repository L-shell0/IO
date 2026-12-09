// Store configuration for SCREENING (Concordium testnet only).
// Reuses the shared x402-demo facilitator auth and testnet constants so the
// facilitator API key is read lazily from its default file and never printed.
import {
  FACILITATOR_URL,
  NETWORK,
  PAY_TO,
  facilitatorAuth,
} from '../../../x402-demo/src/config.js';

export { FACILITATOR_URL, NETWORK, PAY_TO, facilitatorAuth };

export const SERVICE_NAME = 'screening';
export const PRICE_MICRO_CCD = '2000000'; // 2 CCD
export const PRICE_CCD = '2';
export const HOST = process.env.HOST ?? '127.0.0.1';
export const PORT = Number(process.env.PORT ?? 4021);
export const SETTLE = process.env.SETTLE === '1';
export const ALLOW_LOCAL_AGENT = process.env.ALLOW_LOCAL_AGENT === '1';
export const ALLOWED_CHAT_URL = process.env.ALLOWED_CHAT_URL?.trim() || null;
export const SCREENING_RECEIPTS = process.env.SCREENING_RECEIPTS?.trim() || null;

export const BADGE_CHECK_BASE = 'https://agent-registry-mcp.concordium.com/v1/badge-check/';
export const REGISTRY_MCP_URL = 'https://agent-registry-mcp.concordium.com/mcp';
export const MAX_REQUEST_BYTES = 8 * 1024;
export const MAX_AGENT_RESPONSE_BYTES = 64 * 1024;
export const PROBE_TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS ?? 15000);
export const LLM_TIME_LIMIT_MS = Number(process.env.LLM_TIME_LIMIT_MS ?? 10000);
