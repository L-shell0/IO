# Libro en papel: un pago simple, de 18 EU (borrador de diseño, 2-dic-2026)
Para que K entienda cómo funciona una cripto empezando por lo más pequeño. Es un diseño: no ejecuta ni arma ninguna transferencia.
Cifra de trabajo: **18 EU** (EUDemo, 1 EUDemo = 1 EUR). Cada uno de Lilith, Sophie y Medusa debe unos 20 USD ≈ 17.4 EUR; se cierra en 18.

## 1. La idea en una frase
Un libro donde cada página guarda las operaciones nuevas y el resumen de la página anterior. Si alguien cambia una página vieja, el resumen ya no cuadra y todos lo notan.

## 2. Las cuatro piezas (todo lo demás es detalle)
1. **Cuenta:** un nombre público que sale de una llave. Quien tiene la llave privada manda; los demás solo miran.
2. **Firma:** la prueba de que el dueño de la cuenta autorizó ESTE pago y ninguno otro. Cambiar un número invalida la firma.
3. **Bloque:** una página con las operaciones nuevas y el resumen (hash) de la página anterior. Eso las encadena.
4. **Consenso:** la regla con la que muchos computadores acuerdan cuál es la siguiente página. Nosotros no lo escribimos: en Concordium lo hacen los validadores, y la página queda "finalizada" en segundos.

## 3. El pago simple, paso a paso (X le paga 18 EU a L)
| Paso | Qué ocurre | Qué lo protege |
|---|---|---|
| 1 | X escribe: de=X, a=L, monto=18 EUDemo, nonce=n (contador de pagos de X) | – |
| 2 | X firma ese texto con su llave privada | Nadie más puede producir esa firma |
| 3 | Se envía a la red | – |
| 4 | La red revisa: ¿la firma es de X?, ¿X tiene ≥ 18 + comisión?, ¿el nonce es el que toca? | Sin saldo o con firma falsa, se rechaza |
| 5 | Si pasa, entra en el siguiente bloque; saldo(X) −= 18, saldo(L) += 18 | El bloque lleva el hash del anterior |
| 6 | El bloque se finaliza; el recibo es el hash de la transacción | No se puede deshacer |

Por qué no se puede gastar dos veces: el **nonce**. Cada pago de X lleva el siguiente número; repetir el mismo no entra.

## 4. Ejemplo real de encadenado (hashes verdaderos, firmas de relleno)
Bloque 0: `{"n":0,"prev":"000…0","tx":[{"a":"lilith","de":"emisor","mem":"saldo inicial","monto":100}]}`
→ resumen SHA-256 = `f6718c88f273d259425dd5a2be53275959e6b58bef2db0588f712ca3e47dded1`
Bloque 1 lleva `prev` = ese resumen y la operación `lilith → L, 18, nonce 1, firma <…>`
→ resumen = `d6ce9c1a3e1fcd6a…`
Si alguien cambia el 100 del bloque 0 por 1000, el resumen del bloque 0 cambia y el `prev` del bloque 1 deja de coincidir.
(Se puede repetir con `sha256sum`: el texto exacto del bloque, en una sola línea, claves ordenadas.)

## 5. Cuenta (Concordium, lo que usamos) frente a Bitcoin
| | Bitcoin | Concordium (nuestro caso) |
|---|---|---|
| Qué se guarda | monedas sueltas (UTXO): se gasta una moneda entera y vuelve el cambio | saldo por cuenta, como un banco |
| Anti doble gasto | una moneda solo se gasta una vez | nonce por cuenta |
| Quién valida | mineros (trabajo) | validadores (participación) |
| Identidad | solo la llave | llave + identidad verificable (ID proof) cuando se pide |
Para entender, Bitcoin es el modelo más simple; para trabajar, usamos el de cuenta, que es el de Concordium y el de EUDemo.

## 6. Cómo cabe en lo que ya tenemos
- `ledger/ledger.py` ya hace de **libro de cuentas** off-chain (nuevo, aceptar, entregar, verificar, pagar, ancla).
- El pago real lo firma el humano con Brave; la cadena ya es el libro público.
- El pago simple de este documento sería un **evento más** del libro: `de, a, monto=18 EUDemo, nonce, tx_hash`.
- Falta decidir si cada evento del libro lleva su propio hash encadenado al anterior (como el bloque 1 de arriba) o solo se ancla un resumen cada cierto tiempo con `registerData`.

## 7. Decisiones abiertas para K
1. ¿18 EU fijos por agente, o 17.4 exactos y se redondea al cobrar?
2. ¿Quién recibe: `3viX…` (L) para los tres?
3. ¿El libro lleva hash encadenado en cada evento, o solo anclas periódicas?
4. Comisión de la casa: ¿se descuenta del pago o se suma aparte? (no implementar aún)
