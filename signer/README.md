# signer — firmar con Browser Wallet desde una página local

Página mínima (sin npm, sin servidor externo) para que **un humano apruebe** en su Browser Wallet las transacciones que
un agente prepara. El agente construye el `job.json`; la wallet muestra la transacción; el humano aprueba; el hash vuelve
al agente por `result.jsonl`. **No hay llaves en este código.**

    cp job.example.json job.json     # editar sender / payload
    python3 -I server.py 8765        # escucha SOLO en 127.0.0.1
    # abrir http://127.0.0.1:8765/ en el navegador donde está la wallet y pulsar "Enviar a la wallet"

Antes de enviar, la página exige: wallet en **testnet** (genesis `4221332d…`) y cuenta seleccionada == `sender`.

## Formato que la extensión espera (leído de su código, v2.12.2)
`sendTransaction(cuenta, tipo, payload, parameters?, schema?)` convierte el payload dentro de la página, así que
**no sirven JSON plano ni objetos con `toJSON()`**: pide `amount.microCcdAmount` (bigint) y `toAddress.decodedAddress`
(32 bytes). `ccd_payload.js` convierte las marcas `{"__bigint":…}` y `{"__address":…}` de `job.json` a ese formato.
Tipos: Update = 2, Transfer = 3, RegisterData = 21 (enum `AccountTransactionType` del SDK).

## Pruebas
    python3 -I -m unittest discover -s tests -v      # desde la raíz del repo; usa node si está instalado
