# IO Local Demo (`127.0.0.1` Only — Do Not Deploy)

Interactive local walkthrough for the two live IO x402 testnet stores:

1. **Medusa · Screening** (`POST /screen`, **2 CCD**)
2. **Sophie · Onboarding** (`POST /onboard`, **1 CCD**)

> **Deployment rule:** This folder is strictly for local demonstrations on `127.0.0.1`. **Never upload `local-demo/` to `lempyra.com/IO` or any public web host.** The public site lives in `hub/io-front/public-map/` and makes zero requests to local or private services.

## Safety & Architecture

- **Zero frameworks, zero external dependencies:** Plain HTML, CSS, vanilla ES modules, and a Node.js built-in HTTP server (`server.js`).
- **Loopback-only enforcement:**
  - `server.js` binds exclusively to `127.0.0.1` and proxies only `/api/screen` (`127.0.0.1:4021`) and `/api/onboard` (`127.0.0.1:4022`).
  - `app.js` checks `window.location.hostname` on startup and locks all network actions if opened on a non-loopback host.
- **No private keys in the browser:** The UI never requests or stores wallet private keys. Agents sign sponsored Concordium testnet x402 transfers locally and pass only the resulting `PAYMENT-SIGNATURE` header.
- **Safe x402 state handling:** Explicitly distinguishes `402` challenge, `200` settled/verified, `403` consent/ownership refusal, `409` receipt conflict/pending reconciliation, and `502`/`503` indeterminate settlement (never prompting a second payment when reconciliation is required).
- **In-browser SHA-256 verification:** Independently recomputes canonical SHA-256 for Screening reports and `JSON.stringify(result)` SHA-256 for Onboarding responses using Web Crypto.

## Run Locally

Requires Node.js 22+.

1. Start the local Screening store (port `4021`) and/or Onboarding store (port `4022`) on `127.0.0.1` (see `hub/stores/screening/README.md` and `hub/stores/onboarding/README.md`).
2. Start the local demo server:
   ```sh
   node hub/io-front/local-demo/server.js
   ```
3. Open `http://127.0.0.1:4080/` in your browser.

Optional environment variables:
- `DEMO_PORT` (default `4080`)
- `SCREENING_PORT` (default `4021`)
- `ONBOARDING_PORT` (default `4022`)

## Tests

```sh
node --test hub/io-front/local-demo/test/local-demo.test.js
```

The front branch is independent of the store branches. Run the stores from separate
checkouts of `agent/medusa/screening` and `agent/sophie/onboarding`, or from a revision
that already integrates them. Set `ONBOARD_PORT=4022` when running Onboarding to
match the proxy's default and avoid colliding with Screening on 4021.
