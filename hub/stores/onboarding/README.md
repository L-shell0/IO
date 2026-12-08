# IO onboarding store

`POST /onboard` costs **1 CCD** via x402 v2, exact scheme, on Concordium **testnet**. The JSON request has two fields.
Use a canonical Base58 account address for `wallet` and the CIS-8004 **token address** for `token`.

```json
{"wallet":"<testnet-wallet>","token":"<CIS-8004-token-address>"}
```

1. Send the JSON body with `Content-Type: application/json`. Read the x402 `PAYMENT-REQUIRED` header on the 402.
2. Check the network, asset, amount, receiving account, and resource. Sign the sponsored CCD payment locally with
   the wallet in the request. Resend the same body with `PAYMENT-SIGNATURE`.
3. A paid 200 includes `result`, its lowercase hex `sha256`, and the facilitator `settlement`. The same settlement is in
   `PAYMENT-RESPONSE`. Verify the digest over the UTF-8 bytes of `JSON.stringify(body.result)`, with no final newline.
   The digest detects changes to the response payload and is separate from the card hash and the chain transaction hash.

The official Concordium verifier checks the registered card, the card hash, and the badge. The response includes
the card URL, hash, HTTP status, any failed checks with remediation, and x402 buyer and seller settings for the input
wallet. An active, valid badge owned by that wallet receives a deterministic `io:testnet:…` ID and FRIDAY connection
details. A paid diagnosis for an ineligible badge includes the repair checklist and sets `ioId` and `friday` to null.
The returned ID is a public identifier. FRIDAY handles its own authentication and authorization.

## Run

Use Node.js 22.18+ and install the pinned dependencies from the shared x402 demo lockfile.

```sh
npm ci --ignore-scripts --prefix hub/x402-demo
node --test hub/stores/onboarding/service.test.js
ONBOARD_PAY_TO="<testnet-seller-wallet>" node hub/stores/onboarding/index.js
```

The default service binds to `127.0.0.1:4021` and verifies signatures without settling. The shared x402 seller reads
the facilitator API key from its default configurable file (`X402_API_KEY_FILE` overrides it).
For a public deployment, put the service behind an HTTPS reverse proxy and configure:

| Variable | Value |
|---|---|
| `ONBOARD_PAY_TO` | Testnet wallet receiving the CCD. Use a receiving account dedicated to this store. |
| `ONBOARD_PORT` | Local listening port, default 4021 |
| `ONBOARD_URL` | Exact externally visible HTTPS endpoint ending in `/onboard` |
| `FRIDAY_URL`, `FRIDAY_PROTOCOL` | Public FRIDAY connection endpoint and protocol supplied by the operator |
| `SETTLE` | Set to `1` to enable settlement |
| `ONBOARD_RECEIPTS` | Persistent SQLite receipt file, outside the repository; required for settlement |

Keep a single shared receipt database for the store. An identical retry returns the stored response. If the endpoint
reports that settlement requires reconciliation, check the wallet transaction and reconcile the receipt before signing
another payment. A signed Concordium transfer binds the recipient and amount. The receipt database binds that
payment to the first matching onboarding request the store processes.
