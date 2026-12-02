"""Pruebas del servidor local de firma (signer/server.py): solo 127.0.0.1, sirve la pagina y guarda el resultado."""
import http.client, json, os, shutil, socket, subprocess, sys, tempfile, time, unittest
RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SIGNER = os.path.join(RAIZ, "signer")

def puerto_libre():
    with socket.socket() as s: s.bind(("127.0.0.1", 0)); return s.getsockname()[1]

class TestServidor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        for n in ("server.py", "index.html", "ccd_payload.js"): shutil.copy(os.path.join(SIGNER, n), cls.dir)
        shutil.copy(os.path.join(SIGNER, "job.example.json"), os.path.join(cls.dir, "job.json"))
        cls.p = puerto_libre()
        cls.proc = subprocess.Popen([sys.executable, "-I", os.path.join(cls.dir, "server.py"), str(cls.p)], stdout=subprocess.DEVNULL)
        for _ in range(50):
            try: socket.create_connection(("127.0.0.1", cls.p), 0.2).close(); break
            except OSError: time.sleep(0.1)
    @classmethod
    def tearDownClass(cls): cls.proc.terminate(); cls.proc.wait(); shutil.rmtree(cls.dir)
    def req(self, m, path, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.p, timeout=5); c.request(m, path, body); r = c.getresponse(); return r.status, r.read()

    def test_sirve_pagina_script_y_job(self):
        for path in ("/", "/ccd_payload.js", "/job.json"): self.assertEqual(self.req("GET", path)[0], 200, path)
        self.assertIn(b"CcdPayload", self.req("GET", "/")[1])
    def test_otras_rutas_404(self):
        self.assertEqual(self.req("GET", "/server.py")[0], 404); self.assertEqual(self.req("GET", "/../etc/passwd")[0], 404)
    def test_guarda_resultado(self):
        st, _ = self.req("POST", "/result", json.dumps({"job": "t", "hash": "ab" * 32}))
        self.assertEqual(st, 200)
        with open(os.path.join(self.dir, "result.jsonl")) as f: ult = json.loads(f.read().splitlines()[-1])
        self.assertEqual(ult["hash"], "ab" * 32); self.assertIn("ts", ult)
    def test_solo_escucha_en_loopback(self):
        out = subprocess.run(["lsof", "-nP", f"-iTCP:{self.p}", "-sTCP:LISTEN"], capture_output=True, text=True).stdout
        if out: self.assertIn("127.0.0.1", out); self.assertNotIn("*:", out)

if __name__ == "__main__": unittest.main()
