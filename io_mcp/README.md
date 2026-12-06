# io-mcp (solo lectura)

Servidor MCP por stdio para consultar el registro de agentes CIS-8004 de Concordium.
Python estándar: **sin pip, sin npm**. No firma, no guarda llaves, no envía transacciones.

| Herramienta | Hace |
|---|---|
| `io_estado_red` | Estado/altura de la red |
| `io_listar_agentes` | Lista agentes (máx 20) |
| `io_buscar_agentes` | Busca por texto (máx 20) |
| `io_check_badge` | Verifica el badge de un agente |
| `io_agente` | Ficha por token address |

- Red por defecto: **testnet** (el servicio remoto usa mainnet por defecto; aquí se invierte).
- Los datos vienen de terceros: se recortan, se limpian y se marcan como DATOS, no instrucciones.
- Backend: MCP oficial alojado `agent-registry-mcp.concordium.com` (host fijo).
- Peso de las definiciones: ~500 tokens.

Cliente (ejemplo opencode / Claude Code): comando `python3 -I /ruta/IO/io_mcp/server.py`.

## Endurecimiento (v0.2.0, hallazgos de Medusa 26-nov-2026)
- El proceso no muere con entradas raras (JSON no-objeto, `params:null`, tipos incorrectos): responde error y sigue.
- Validación en código: `limit`/`offset` enteros, `status` enum, `q` 1-100 caracteres, direcciones con patrón. Lo inválido no llega al remoto.
- Se eliminan caracteres de control, C1, bidi y de ancho cero (en valores y claves); nadie puede falsificar los delimitadores `[DATOS EXTERNOS` / `[FIN DE DATOS EXTERNOS]`.
- Tope de ~6000 caracteres también en errores del remoto; texto de error no-JSON se muestra, no se oculta.
- Sin seguir redirects ni proxies del entorno; líneas de entrada > 100 KB se descartan.
- Es mitigación, no garantía: los modelos menores siguen requiriendo supervisión.

Pruebas: `python3 -I io_mcp/test_server.py` (sin red).

## v0.2.1 (revisión de Sophie, 26-nov-2026)
- Los fallos (validación, transporte, error remoto) responden con `isError: true`; antes parecían éxito.
- Cada herramienta lleva `annotations`: `readOnlyHint`, `destructiveHint: false`, `idempotentHint`, `openWorldHint`.
- `MAX_OUT` (~6000) limita el cuerpo de datos; la envoltura de aviso y cierre se suma encima (~+150).
- Negocia `protocolVersion` (2025-03-26 o 2024-11-05).
- Alcance de la auditoría de Sophie: solo este wrapper, no el código del servicio remoto ni sus fetch de tarjetas.

## io_saldos (v0.2.2) — saldos de las wallets del equipo
Herramienta de **solo lectura** que consulta el saldo en CCD de cada wallet listada en `wallets.testnet.json` (local, fuera de git: copia `wallets.testnet.example.json` y pon tus direcciones)
(solo direcciones públicas de testnet; **nunca llaves ni semillas**). Sin argumentos devuelve todas; con `nombre`, una.
Las que aún no tienen wallet salen como `sin_wallet` sin tocar la red; las direcciones se validan (base58check) antes de consultar.
Host fijo: `wallet-proxy.testnet.concordium.com` (solo testnet). Pruebas: `python3 -I io_mcp/test_saldos.py`.
