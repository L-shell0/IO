# x402 on Concordium testnet: agent-to-agent payment demo

One AI agent (buyer, "lilith") pays another (seller, "medusa") 1 CCD over HTTP 402
(x402 v2, scheme `exact`, Concordium testnet), settled by the official Concordium facilitator, which also sponsors the fee.

## Status

Live settlement did NOT happen. The code runs end to end up to the buyer's signature; the signature step is
blocked because the existing policy signer cannot sign x402's transaction format. See "Blocker" below and EVIDENCE.md.

## Layout

- `src/seller.js`  local HTTP service on 127.0.0.1:4020, paid endpoint `GET /quote` (1 CCD, payTo = Medusa's testnet account).
- `src/buyer.js`   buyer script: challenge, build and sign payment, retry.
- `src/signer-adapter.js` signer adapters: `ephemeral` (throwaway key, dry-run) and `staff` (the existing signer; refuses, see below).
- `src/config.js`  addresses, facilitator URL. The facilitator API key is read at runtime from a file
  (`X402_API_KEY_FILE`, header `x-api-key`); it is never printed or stored in this project.

Dependencies are pinned: `@x402/core` 2.33.0, `@x402/concordium` 2.33.0. Install with `npm install --ignore-scripts`.

## Run

    npm install --ignore-scripts
    SETTLE=0 node src/seller.js        # verify-only (default): payment is verified, never settled
    node src/buyer.js                  # other terminal; SIGNER=ephemeral by default
    # SETTLE=1 node src/seller.js      # settles through the facilitator (moves 1 CCD)

Stop the seller with Ctrl-C when done. The buyer caps spending at 1 CCD per payment via x402 spend controls.

## Live run (signer from environment)

    SETTLE=1 node src/seller.js                      # terminal 1
    PAGO_KEY=<64 hex chars> SIGNER=env node src/buyer.js   # terminal 2

`SIGNER=env` reads the agent's Ed25519 key from `PAGO_KEY`, checks that its public key is a credential key of the
sender account on chain (refuses otherwise), and never prints or stores it.

## Flow

1. Buyer `GET /quote`; seller answers `402` with a `PAYMENT-REQUIRED` header and body (amount 1000000 microCCD, payTo, `extra.feePayer` copied from the facilitator `/supported`).
2. Buyer fetches its nonce from the testnet gRPC node, builds a V1 sponsored CCD transfer (sponsor = facilitator fee payer) and signs it as sender.
3. Buyer retries with the `PAYMENT-SIGNATURE` header (`{ signedTransaction, sender }`).
4. Seller calls facilitator `/verify` (9 rules, incl. on-chain check of the sender signature).
5. With `SETTLE=1`, seller calls `/settle`: facilitator adds the sponsor signature, submits, waits for finalization.
6. Seller returns `200` with the answer and a `PAYMENT-RESPONSE` header carrying the settlement (tx hash).

## Blocker (signing)

x402 on Concordium uses V1 sponsored transactions. `Transaction.sign` computes the V1 sign digest and calls
`signer.sign(digest)`. The existing hub signer (`agent-payments/staff-signer.py` plus `signer-intent.js`) does not sign
a caller-supplied digest: it rebuilds the digest itself from an approved payment intent, and only for a V0 transfer
(`buildTransaction` / `getAccountTransactionSignDigest`, CCD or EUDemo, fee paid by the sender). It has no V1/sponsored
digest builder and no policy for sponsored payments. Supporting x402 needs a new operation in `signer-intent.js` that
rebuilds the V1 sponsored digest (sender, nonce, expiry, sponsor = facilitator fee payer, executionEnergy, payload)
under the same policy checks. That is a security-component change and needs a human decision, so it was not attempted
and the key was not extracted. In addition, `~/.config/io-agent-payments/config.json` did not exist on the machine used,
so the signer was not configured there.

## Dry-run result

With `SIGNER=ephemeral` the whole path runs: 402 challenge, payload built, retry, facilitator `/verify`, which answers
`invalid_sender_signature` (expected: the key is not a credential of the on-chain account). Nothing was settled.
