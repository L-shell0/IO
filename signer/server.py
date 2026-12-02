#!/usr/bin/env python3
"""Servidor local (solo 127.0.0.1) para firmar con Browser Wallet. Sirve index.html + job.json y recibe el resultado.
Uso: python3 -I server.py [puerto]   -> abre http://127.0.0.1:8765/ en el Brave donde esta la wallet.
No guarda llaves; solo el hash de la transaccion que devuelve la wallet."""
import http.server, json, os, sys, time
AQUI = os.path.dirname(os.path.abspath(__file__))
PUERTO = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
class H(http.server.BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="text/plain; charset=utf-8"):
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path in ("/", "/index.html"):
            self._send(200, open(os.path.join(AQUI, "index.html"), "rb").read(), "text/html; charset=utf-8")
        elif self.path == "/ccd_payload.js":
            self._send(200, open(os.path.join(AQUI, "ccd_payload.js"), "rb").read(), "application/javascript")
        elif self.path == "/job.json":
            self._send(200, open(os.path.join(AQUI, "job.json"), "rb").read(), "application/json")
        else: self._send(404, b"no")
    def do_POST(self):
        if self.path != "/result": return self._send(404, b"no")
        n = min(int(self.headers.get("Content-Length", 0)), 20000)
        d = json.loads(self.rfile.read(n) or b"{}")
        d["ts"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        with open(os.path.join(AQUI, "result.jsonl"), "a", encoding="utf-8") as f: f.write(json.dumps(d, ensure_ascii=False) + "\n")
        self._send(200, b"ok")
    def log_message(self, *a): pass
print(f"firma: http://127.0.0.1:{PUERTO}/  (Ctrl+C para cerrar)")
http.server.ThreadingHTTPServer(("127.0.0.1", PUERTO), H).serve_forever()
