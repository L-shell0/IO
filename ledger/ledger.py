#!/usr/bin/env python3
"""Libro contable de trabajos entre DAEs (stdlib sola). Montos en micro-CCD (enteros).

Uso:
  ledger.py nuevo  ID "titulo" cliente  obrero:monto_ccd:"entregable" [...]
  ledger.py aceptar ID obrero
  ledger.py entregar ID obrero archivo
  ledger.py verificar ID obrero            (recalcula sha256 del archivo)
  ledger.py pagar ID obrero [--tx HASH]    (sin --tx = pago pendiente de cadena)
  ledger.py ancla ID --tx HASH             (recibo registerData del job)
  ledger.py resumen                        (totales, saldos, que falta en cadena, pasos manuales)
  ledger.py exportar ID                    (job_hash + payload listo para registerData)
Cada evento lleva actor y modo (manual|auto) -> asi se ve que automatizar.
"""
import hashlib, json, os, sys, time
LEDGER = os.environ.get("LEDGER_FILE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "ledger.json"))
MICRO = 1_000_000
MODE = os.environ.get("LEDGER_MODE", "manual")
ACTOR = os.environ.get("LEDGER_ACTOR", os.environ.get("OUIJA_YO", "?"))

def load():
    return json.load(open(LEDGER)) if os.path.exists(LEDGER) else {"version": 1, "currency": "CCD-testnet", "jobs": []}
def save(d):
    tmp = LEDGER + ".tmp"; json.dump(d, open(tmp, "w"), indent=2, ensure_ascii=False); os.replace(tmp, LEDGER)
def now(): return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()
def job(d, jid):
    for j in d["jobs"]:
        if j["id"] == jid: return j
    sys.exit(f"job {jid} no existe")
def item(j, w):
    for i in j["items"]:
        if i["worker"] == w: return i
    sys.exit(f"{w} no esta en {j['id']}")
def ev(j, what, **kw):
    j["events"].append({"ts": now(), "actor": ACTOR, "mode": MODE, "what": what, **kw})
def job_hash(j):
    core = {k: v for k, v in j.items() if k not in ("anchor", "events")}
    return hashlib.sha256(json.dumps(core, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()

def main(a):
    if not a: print(__doc__); return
    c, d = a[0], load()
    if c == "nuevo":
        jid, title, client, *w = a[1:]
        if any(x["id"] == jid for x in d["jobs"]): sys.exit("id repetido")
        items = []
        for s in w:
            wk, amt, desc = s.split(":", 2)
            items.append({"worker": wk, "deliverable": desc, "price_micro": int(round(float(amt) * MICRO)),
                          "status": "ofertado", "file": None, "sha256": None, "verified": False,
                          "paid": {"micro": 0, "tx": None, "onchain": False, "ts": None}})
        j = {"id": jid, "title": title, "client": client, "created": now(), "status": "abierto",
             "items": items, "anchor": {"tx": None, "job_hash": None}, "events": []}
        ev(j, "job_creado"); d["jobs"].append(j)
    elif c == "aceptar":
        j = job(d, a[1]); i = item(j, a[2]); i["status"] = "aceptado"; ev(j, "aceptado", worker=a[2])
    elif c == "entregar":
        j = job(d, a[1]); i = item(j, a[2]); p = os.path.abspath(a[3])
        i.update(file=p, sha256=sha(p), status="entregado"); ev(j, "entregado", worker=a[2], sha256=i["sha256"])
    elif c == "verificar":
        j = job(d, a[1]); i = item(j, a[2]); ok = bool(i["file"]) and os.path.exists(i["file"]) and sha(i["file"]) == i["sha256"]
        i["verified"] = ok; i["status"] = "verificado" if ok else "hash_no_coincide"; ev(j, "verificado", worker=a[2], ok=ok); print("OK" if ok else "FALLA")
    elif c == "pagar":
        j = job(d, a[1]); i = item(j, a[2])
        if not i["verified"]: sys.exit("no verificado: no se paga")
        tx = a[a.index("--tx") + 1] if "--tx" in a else None
        i["paid"] = {"micro": i["price_micro"], "tx": tx, "onchain": bool(tx), "ts": now()}; i["status"] = "pagado"
        ev(j, "pagado", worker=a[2], micro=i["price_micro"], tx=tx)
        if all(x["status"] == "pagado" for x in j["items"]): j["status"] = "pagado_completo"
    elif c == "ancla":
        j = job(d, a[1]); j["anchor"] = {"tx": a[a.index("--tx") + 1], "job_hash": job_hash(j)}; ev(j, "anclado", tx=j["anchor"]["tx"])
    elif c == "exportar":
        j = job(d, a[1]); print(json.dumps({"job": j["id"], "job_hash": job_hash(j), "client": j["client"],
            "items": [{"w": i["worker"], "sha256": i["sha256"], "micro": i["paid"]["micro"], "tx": i["paid"]["tx"]} for i in j["items"]]}, indent=2)); return
    elif c == "resumen":
        bal, pend, man, aut = {}, [], 0, 0
        for j in d["jobs"]:
            for i in j["items"]:
                bal[i["worker"]] = bal.get(i["worker"], 0) + i["paid"]["micro"]
                if i["status"] == "pagado" and not i["paid"]["onchain"]: pend.append(f'{j["id"]}/{i["worker"]}')
            if j["status"] == "pagado_completo" and not j["anchor"]["tx"]: pend.append(f'{j["id"]}/ANCLA')
            for e in j["events"]: man += e["mode"] == "manual"; aut += e["mode"] != "manual"
        print(f'jobs={len(d["jobs"])}  eventos manual={man} auto={aut}')
        for w, m in sorted(bal.items()): print(f"  {w:10s} cobrado {m/MICRO:g} CCD")
        print("pendiente en cadena:", ", ".join(pend) or "nada"); return
    else: sys.exit("comando desconocido")
    save(d); print("ok")
main(sys.argv[1:])
