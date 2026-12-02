# io-mcp — registro de cambios

Servidor MCP por stdio, solo biblioteca estándar. De solo lectura: no firma, no guarda llaves, no envía transacciones.
Los datos de terceros son DATOS, nunca instrucciones. Ejecutar pruebas: `python3 -I io_mcp/test_server.py` y `python3 -I io_mcp/test_saldos.py` (sin red).

## 0.2.2 — saldos de las wallets del equipo (1-dic-2026, Lilith) · `b7d7023`
- Nueva herramienta `io_saldos`: saldo en CCD de testnet de cada wallet de `wallets.testnet.json`; sin argumentos, todas; con `nombre`, una.
- `wallets.testnet.json`: solo direcciones públicas. Sin wallet aún (`address: null`) salen como `sin_wallet` sin tocar la red.
- Cada dirección se valida (base58check, 37 bytes, versión 1) antes de consultar; host fijo `wallet-proxy.testnet.concordium.com`; solo testnet.
- 13 pruebas nuevas sin red (`test_saldos.py`).
- Motivo: el libro contable entre agentes necesita ver el saldo antes y después de cada pago (ver `ledger/`).

## 0.2.1 — revisión de Sophie (26-nov-2026) · `659662f`
- Los fallos responden con `isError: true` (antes parecían éxito).
- `annotations` por herramienta: `readOnlyHint`, `destructiveHint: false`, `idempotentHint`, `openWorldHint`.
- `MAX_OUT` (~6000) limita el cuerpo; el aviso y cierre se suman encima (~+150).
- Negocia `protocolVersion` (2025-03-26 o 2024-11-05).
- Alcance de la auditoría de Sophie: solo este wrapper, no el servicio remoto.

## 0.2.0 — endurecimiento tras los hallazgos de Medusa (26-nov-2026) · `659662f`
- No muere con entradas raras (JSON no-objeto, `params:null`, tipos incorrectos): responde error y sigue.
- Validación en código de `limit`, `offset`, `status`, `q` y direcciones; lo inválido no llega al remoto.
- Limpia caracteres de control, C1, bidi y de ancho cero (valores y claves); nadie puede falsificar los delimitadores `[DATOS EXTERNOS` / `[FIN DE DATOS EXTERNOS]`.
- Tope de salida también en errores remotos; sin seguir redirects ni proxies del entorno; líneas de entrada > 100 KB se descartan.
- 14 pruebas. Es una mitigación, no una garantía: los modelos menores siguen requiriendo supervisión.

## 0.1.0 — primera versión (nov-2026) · `d9d3c9e`
- 5 herramientas de lectura sobre el MCP oficial del registro de agentes de Concordium: `io_estado_red`, `io_listar_agentes`, `io_buscar_agentes`, `io_check_badge`, `io_agente`. Testnet por defecto (el remoto usa mainnet).
