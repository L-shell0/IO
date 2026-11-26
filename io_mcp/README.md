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
