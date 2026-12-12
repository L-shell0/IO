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

## Solana Devnet · Library

Use Node 22+ with SQLite support. Install the locked packages with `npm ci --ignore-scripts` from this directory. The existing Concordium demo commands continue to use Concordium; the Library selects Solana with `LIBRARY_CHAIN=solana`.

The Solana example uses [x402 V2 exact](https://solana.com/developers/docs/payments/agentic-payments/x402), the [public x402 facilitator](https://x402.org/facilitator/supported), and [Circle's official devnet USDC mint](https://developers.circle.com/stablecoins/usdc-contract-addresses). A chapter costs **0.005 devnet USDC** (5,000 base units). Use two fresh devnet wallets with USDC token accounts and fund the buyer with [Circle's testnet faucet](https://faucet.circle.com/). The faucet uses reCAPTCHA. The facilitator sponsors the transaction fee. Keep the Solana CLI-format keypair files outside Git with mode 0600.

In both shells, export the public wallet addresses and choose a persistent receipt database outside the checkout:

```sh
export SOLANA_PAY_TO=<seller-public-key>
export SOLANA_BUYER=<buyer-public-key>
export LIBRARY_RECEIPTS=/absolute/path/library-solana.sqlite
```

From `hub/x402-demo`, start the loopback seller and run the buyer:

```sh
LIBRARY_CHAIN=solana SETTLE=1 node ../stores/library/index.js

# In the buyer shell, first verify the 402 offer.
node src/buy-solana.js art-of-war 1

# Authorize exactly one payment and exercise the duplicate protections.
SOLANA_BUYER_KEYPAIR=/absolute/path/buyer.keypair.json \
  SOLANA_PAY=1 SOLANA_REPLAY=1 node src/buy-solana.js art-of-war 1
```

The buyer prints the chapter, its SHA-256, the finalized signature and its devnet explorer link. A retry with the same payment and chapter returns the original receipt. Reusing it for a different chapter returns HTTP 409. The server reserves the payment before settlement and checks the finalized Solana transaction against the signed message, payer, recipient, mint and amount before releasing a chapter.

If settlement is uncertain, get the original signature from the devnet explorer or seller output. Keep the original receipt database and use the same chapter, wallet configuration, and offered amount for recovery. If the price changed, temporarily set `SOLANA_PRICE_BASE_UNITS` in both shells to the original amount. Run the buyer with `SOLANA_RECOVER_SIGNATURE=<original-signature>` and with `SOLANA_PAY` unset. Recovery reads the already-finalized wire transaction and completes its existing receipt without a signing key or a settlement call.

Run the tests from this directory:

```sh
node --test test/solana-library.test.js ../stores/library/service.test.js
```
