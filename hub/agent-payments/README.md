# Pagos entre agentes

CLI de Concordium testnet para un pago por orden. Requiere Node 22.13+ con SQLite, las dependencias fijadas en `hub/package-lock.json` y, para firmar, un intérprete Python con `cryptography` y un conector local autorizado.

## Configuración local

Desde `hub`, instala las dependencias con `npm ci --ignore-scripts`. K prepara `~/.config/io-agent-payments/config.json` a partir de `config.example.json`, usando directorio privado (700) y archivo privado (600). Las direcciones deben ser canónicas. K define los alias aprobados en `destinations` y vincula cada `AGENT_ID` a su cuenta y a su origen de firma. El ejemplo solo contiene marcadores. No se pasan claves como argumentos, variables de entorno ni contenido del JSON de configuración.

- `signer.python` elige el ejecutable de Python y `signer.connectionModule` apunta a la ruta absoluta del adaptador privado. El adaptador exporta `db(dsn)` y devuelve una conexión de tipo DB-API compatible con parámetros nombrados de Oracle. El módulo y sus credenciales quedan fuera de Git.
- Para cada agente, `keySource` define DSN, tabla, ID de fila y columnas de entrada, agente y texto. La búsqueda usa tanto el ID como `AGENT_ID`. El texto de la fila debe contener un solo valor hexadecimal de 64 caracteres. Cuando el esquema exige un identificador numérico adicional, configura `keySource.identity` junto con `keySource.columns.identity`. Si falta la fila o hay varias, la firma se detiene.

Usa el mismo directorio local para todos los procesos que pagan desde una cuenta. La exclusión y la idempotencia de SQLite dependen de que compartan ese estado. Si operas la misma cuenta desde varios equipos, coordina el envío desde un solo equipo.

## Uso

Los valores del ejemplo son ficticios. El monto se escribe en unidades humanas y el programa lo convierte con precisión a unidades base. Límites por orden de 10.000 CCD y 100 EUDemo. Se comprueba el saldo disponible y se reservan 10 CCD para comisión.

```sh
AGENT_ID=agente-ejemplo node agent-payments/pay.mjs --para destino-ejemplo --activo CCD --monto 2.50
AGENT_ID=agente-ejemplo node agent-payments/pay.mjs --para destino-ejemplo --activo CCD --monto 2.50 --orden orden-ejemplo-001 --enviar
AGENT_ID=agente-ejemplo node agent-payments/pay.mjs --status HASH_DE_LA_TRANSACCION
node agent-payments/pay.mjs --memos HASH_DE_LA_TRANSACCION
```

La vista previa consulta la cadena. Con autorización explícita, `--enviar` exige un ID de orden estable. Reusar un ID devuelve el recibo existente si coinciden los datos. El firmante consulta solo la fila configurada para su agente, reconstruye el digest a partir de la política local aprobada, comprueba la cadena antes de firmar y solo devuelve datos públicos o una firma al pagador.

La cuenta se reserva temporalmente durante la preparación. Una reserva vencida puede reemplazarse y su firmante anterior ya no puede registrar ni transmitir el pago. El hash queda registrado antes de transmitir. Ante un envío incierto, usa el hash del recibo con `--status`. El verificador comprueba el evento finalizado. Una transacción no encontrada sigue pendiente mientras no pueda probarse su vencimiento en un bloque finalizado con el nonce sin consumir. Si el nonce ya se consumió, la cuenta queda bloqueada para revisión. Con el código de salida 2, consulta el estado indicado antes de crear otra orden. Conserva `orders.sqlite3` como registro local de reconciliación.

La consulta pública `--memos` lee por hash sin configuración local ni firmante. Para una transferencia finalizada, muestra la nota opcional de CCD o de un token como EUDemo, conserva los bytes en hex y muestra el valor decodificado cuando es CBOR válido o texto UTF-8 sin envoltura en CCD. Una lista vacía indica que no hay memo.

## Pruebas

Desde `hub`, ejecuta `npm test`. Las pruebas del CLI usan un nodo simulado, claves efímeras y SQLite temporal. No llaman al firmante real ni transmiten fondos.
