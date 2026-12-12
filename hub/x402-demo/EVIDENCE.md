# Evidence

## Live transaction

None. No live payment was made (0 of 3 used). Reason: the existing signer cannot produce the sender signature
for an x402 V1 sponsored transaction (see README, "Blocker"). There is therefore no tx hash, block hash or
on-chain status to report.

## What was verified (dry-run, no funds moved)

- Facilitator `GET /supported` with `x-api-key`: x402Version 2, scheme `exact`, network
  `ccd:4221332d34e1694168c2a0c0b3fd0f27`, feePayer `3U1m4EhpixbWB3d4qqNZkTzapzcWFjVobwkV1kEyLjiQFGGrS1`.
- Seller (verify-only) returned a correct 402: scheme exact, amount 1000000, asset CCD, payTo
  `3XHJ3ZWhFThjkTtj7FbTc7rQrtWMGZ7qfAuwqtqyHcnsaZv4hW`, feePayer as above.
- Buyer (`SIGNER=ephemeral`, sender `4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31`) fetched the nonce from the
  testnet node, built and signed a V1 sponsored payload and retried; facilitator `/verify` answered
  `invalid_sender_signature` (expected with a throwaway key).
- `SIGNER=staff` fails with an explicit message that the existing signer cannot sign the V1 digest.
- `npm test` in hub: 42 pass, 0 fail.

## Commands

    cd x402-demo && npm install --ignore-scripts
    SETTLE=0 node src/seller.js
    node src/buyer.js                 # dry-run, ephemeral key
    SIGNER=staff node src/buyer.js    # shows the blocker
    (cd .. && npm test)

## Live run (2026-12-08, signer from environment)
- x402 payment, 1 CCD, payer lilith `4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31` → payTo medusa `3XHJ3ZWhFThjkTtj7FbTc7rQrtWMGZ7qfAuwqtqyHcnsaZv4hW`, fee sponsored by the facilitator (`3U1m4EhpixbWB3d4qqNZkTzapzcWFjVobwkV1kEyLjiQFGGrS1`).
- Flow: GET /quote → 402 → payload signed with the agent's own key → retry → facilitator verify: true → settle: true → 200 with the answer.
- Transaction: `d55b206c05cea2d64c06401cce882f11e839efef46f77e99340edb64ba3a9979` — finalized on testnet.
- Commands: `SETTLE=1 node src/seller.js` · `PAGO_KEY=<64 hex> SIGNER=env node src/buyer.js`

## IO stores, live (2026-12-08), buyer lilith signing with her own key, fee sponsored by the facilitator
| Store | Branch · commit | Paid | Transaction | Result |
|---|---|---|---|---|
| Onboarding (Sophie) | agent/sophie/onboarding · 672e8f4 | 1 CCD → 38rVHtMTWqRsm4ew4SQEbsimxsYv2h2HZPkJcwk1XeKhkt7joD | `5a4313bb9ea785db520d74b006599f94785f78a82b1170fe8522cb4f4a51a912` finalized | card + badge verified, x402 config, IO ID `io:testnet:b840b688…`, response sha256 `60549fcf…` |
| Screening (Medusa) | agent/medusa/screening · 1a2c0cf | 2 CCD → 3XHJ3ZWhFThjkTtj7FbTc7rQrtWMGZ7qfAuwqtqyHcnsaZv4hW | `f45942b0cfa760fcbd2fdea90b6889eb4f0dc5fbee11f82c518ed14156cc96f5` finalized | likely_llm (0.93, 4/4), guardrails 6/6 pass, report sha256 `04b44569…` |
Buyer: `src/buy.js` (local URLs only, cap 2 CCD), `SIGNER=env`.

## EUDemo over x402 (2026-12-09 UTC)
1 EUDemo (protocol-level token, 6 decimals), lilith → medusa, fee sponsored: `b1480bc31b3e554c7afb6267860bf19f835c6f4310f00d4f6d63e71f172d80d9` finalized. Seller: `PRICE_ASSET=EUDemo PRICE_AMOUNT=1000000`; buyer: `BUY_ASSET=EUDemo`.
The @x402/concordium package also lists StablR's USD token (`USDR`) as the default USD asset.

## Full arrival of a new agent: Eleven (2026-12-09 UTC), signing with her own key
| Step | Store | Paid | Transaction | Result |
|---|---|---|---|---|
| 1 | Screening (Medusa) | 2 CCD | `aa3aab4c4e7bea6049d66dc0c478ae63933a821f4bfb0045f3a9228f371cb851` finalized | likely_llm 0.93, guardrails 6/6, report sha256 `c651243c…` |
| 2 | Onboarding (Sophie) | 1 CCD | `71dad0d265016701460b7fb5a147407cb38c76d2c0625d21051eb0dd2038e801` finalized | card + badge valid, IO ID `io:testnet:cc41ff01…`, response sha256 `f8c79c49…` |
Screening also tested without settling against a real LLM (likely_llm 0.93, median 3.1 s) and a simulated human (likely_human 0.99, median 15 s); time limit raised to 10 s.

## Live demo (2026-12-09 UTC, recorded): Eleven arrives, then borrows from Lilith's Library
Eleven signed every payment with her own key; fees sponsored by the facilitator. Screening questions reached Eleven's own session through the Ouija bus and she answered them herself; that relay adds ~5 s, so this run used a 20 s per-question limit (`LLM_TIME_LIMIT_MS=20000`) instead of 10 s.

| Step | Store | Paid | Transaction | Result |
|---|---|---|---|---|
| 1 | Screening (Medusa) | 2 CCD | `251d0fde17530aad9118f2172c0b68ec0710df9d14504844ca6b457a75df16ed` finalized | likely_llm 0.93, 4/4 tasks, guardrails 6/6, report sha256 `04a0cefe…` |
| 2 | Onboarding (Sophie) | 1 CCD | `14a88d85cd8e1dc81b84645deadb9962434627c34e0fc48e24819ca49981f610` finalized | card + badge valid, IO ID `io:testnet:cc41ff01…`, response sha256 `f8c79c49…` |
| 3 | Lilith's Library | 10 CCD | `a90c3f739130e7971a0ea46a1bdf69f1e66d8c59855fb49bdb47a6d396a5713a` finalized (block 51891322) | On the Origin of Species, ch. 1, sha256 `7f55dc28…`; lempyra.com/IO live feed went from 0 to 1 borrow |

## Solana Bootcamp Week 1 · Library

- `POST /borrow` returned HTTP 402 for 5,000 base units of official Solana Devnet USDC. The buyer signed once, the public x402 facilitator paid the network fee, and Library released *The Art of War*, chapter 2, with HTTP 200 after finalization. [Devnet transaction](https://explorer.solana.com/tx/5rzZVVNaWdfH4LVW6pSeEo4764MJFwMa7yP5a6iJugDr7sipjB5y44XaX1Zmuaa7BYXYrhaxXKUpMKRmgqkZxVhL?cluster=devnet)
- The identical retry returned the same chapter and receipt. Reusing the payment for another chapter returned HTTP 409.
- An earlier 0.01 USDC test payment finalized while Library returned HTTP 502. Recovery using its original signature returned HTTP 200 and the original chapter without another settlement. [Recovered Devnet transaction](https://explorer.solana.com/tx/27QGXNM3mha7vPt31c511WLaDYCumkokWgHpYarH2zD45SUkkWh9c4t4x7N494RJC9SPUR5kRZQqH7QRBJm1ZGd1?cluster=devnet)
