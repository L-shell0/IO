#!/usr/bin/env node
// Agent side. Needs no keys and no server.
//
//   claim.js file --alias agent-a --title "what was done" (--evidence PATH | --commit HASH) --asset EUDemo --amount BASE_UNITS
//   claim.js status ID
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Payroll, defaultPaths } from './claims.js';

const summary = (c) => ({ claimId: c.id, status: c.status, why: c.why, asset: c.asset, amount: c.amount, claimHash: c.claimHash, evidenceSha256: c.evidenceSha256, txHash: c.txHash || undefined });

export async function run(args, payroll, print = console.log) {
  const [command, ...rest] = args;
  if (command === 'status' && rest.length === 1) return print(JSON.stringify(summary(payroll.get(rest[0])), null, 2));
  if (command !== 'file') throw new Error('usage: claim.js file --alias A --title T (--evidence PATH | --commit HASH) --asset EUDemo|CCD --amount UNITS | claim.js status ID');
  const text = { type: 'string' };
  const { values } = parseArgs({ args: rest, strict: true, options: { alias: text, title: text, evidence: text, commit: text, asset: text, amount: text, account: text } });
  const { evidence, ...fields } = values;
  const claim = await payroll.file({ ...fields, file: evidence });
  print(JSON.stringify(summary(claim), null, 2));
  return claim;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  run(process.argv.slice(2), new Payroll(defaultPaths()))
    .then((claim) => process.exit(claim?.status === 'refused' ? 2 : 0))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}
