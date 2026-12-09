import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const FACILITATOR_URL = 'https://x402-facilitator.testnet.concordium.com';
export const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
export const PRICE_MICRO_CCD = '1000000'; // 1 CCD
export const PAY_TO = '3XHJ3ZWhFThjkTtj7FbTc7rQrtWMGZ7qfAuwqtqyHcnsaZv4hW'; // medusa (testnet)
export const BUYER = process.env.BUYER ?? '4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31'; // default: lilith (testnet)
export const HOST = '127.0.0.1';
export const PORT = Number(process.env.PORT ?? 4020);

// The API key is read lazily, kept in memory only, and never logged.
export function facilitatorAuth() {
  const path = process.env.X402_API_KEY_FILE ?? join(homedir(), '.config/io-x402/api-key');
  const key = readFileSync(path, 'utf8').trim();
  const headers = { 'x-api-key': key };
  return async () => ({ verify: headers, settle: headers, supported: headers });
}
