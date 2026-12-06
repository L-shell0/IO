// Loads a Browser Wallet single-account export. Nothing derived from the file content is ever put
// into an error message, a log line or a return value other than the address and a signer object.
import { join } from 'node:path';
import { AccountAddress, buildAccountSigner, parseWallet } from '@concordium/web-sdk';
import { ALIAS_RE } from './constants.js';
import { checkPrivate, readPrivate } from './fsutil.js';

export function loadWallet(dir, alias) {
  if (!ALIAS_RE.test(alias)) throw new Error('invalid wallet alias');
  checkPrivate(join(dir, 'keys'), 'dir');
  let text;
  try {
    text = readPrivate(join(dir, 'keys', `${alias}.export`), 100_000);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`wallet ${alias}: no export file`);
    throw error;
  }
  try {
    const wallet = parseWallet(text);
    if (wallet.environment !== 'testnet') throw new Error('environment');
    const address = AccountAddress.toBase58(AccountAddress.fromBase58(wallet.value.address));
    const signer = buildAccountSigner(wallet);
    if (signer.getSignatureCount() < 1n) throw new Error('no keys');
    return { address, signer };
  } catch {
    throw new Error(`wallet ${alias}: not a usable testnet account export`);
  }
}
