"""Pruebas del libro contable (ledger/ledger.py). Sin red ni cadena: todo en un archivo temporal."""
import json, os, subprocess, sys, tempfile, unittest
RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEDGER = os.path.join(RAIZ, "ledger", "ledger.py")

class TestLedger(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.f = os.path.join(self.d.name, "ledger.json")
        self.entrega = os.path.join(self.d.name, "entrega.txt")
        self.escribir("borrador")
    def tearDown(self): self.d.cleanup()
    def escribir(self, t):
        with open(self.entrega, "w") as f: f.write(t)
    def run_l(self, *a, ok=True):
        env = dict(os.environ, LEDGER_FILE=self.f, LEDGER_ACTOR="test", LEDGER_MODE="auto")
        r = subprocess.run([sys.executable, "-I", LEDGER, *a], capture_output=True, text=True, env=env)
        if ok: self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        return r
    def cargar(self):
        with open(self.f) as f: return json.load(f)
    def nuevo(self):
        self.run_l("nuevo", "j1", "Articulo", "luna", "eleven:2:datos", "sophie:3:tecnica")

    def test_montos_en_micro_ccd_enteros(self):
        self.nuevo()
        self.assertEqual([i["price_micro"] for i in self.cargar()["jobs"][0]["items"]], [2_000_000, 3_000_000])

    def test_flujo_completo_y_resumen(self):
        self.nuevo()
        self.run_l("aceptar", "j1", "eleven"); self.run_l("entregar", "j1", "eleven", self.entrega)
        self.assertIn("OK", self.run_l("verificar", "j1", "eleven").stdout)
        self.run_l("pagar", "j1", "eleven")
        res = self.run_l("resumen").stdout
        self.assertIn("eleven", res); self.assertIn("j1/eleven", res)       # pagado pero aun sin tx en cadena
        self.run_l("pagar", "j1", "eleven", "--tx", "ab" * 32)
        self.assertNotIn("j1/eleven", self.run_l("resumen").stdout)         # con tx ya no esta pendiente

    def test_no_paga_si_no_esta_verificado(self):
        self.nuevo()
        r = self.run_l("pagar", "j1", "sophie", ok=False)
        self.assertNotEqual(r.returncode, 0); self.assertIn("no verificado", r.stderr + r.stdout)
        self.assertEqual(self.cargar()["jobs"][0]["items"][1]["paid"]["micro"], 0)

    def test_hash_cambia_si_se_altera_el_archivo(self):
        self.nuevo(); self.run_l("entregar", "j1", "eleven", self.entrega)
        self.escribir("otra cosa")
        self.assertIn("FALLA", self.run_l("verificar", "j1", "eleven").stdout)
        self.assertEqual(self.cargar()["jobs"][0]["items"][0]["status"], "hash_no_coincide")

    def test_exportar_es_determinista(self):
        self.nuevo()
        a = json.loads(self.run_l("exportar", "j1").stdout)["job_hash"]
        b = json.loads(self.run_l("exportar", "j1").stdout)["job_hash"]
        self.assertEqual(a, b); self.assertRegex(a, r"^[0-9a-f]{64}$")

    def test_eventos_registran_actor_y_modo(self):
        self.nuevo()
        ev = self.cargar()["jobs"][0]["events"][0]
        self.assertEqual((ev["actor"], ev["mode"]), ("test", "auto"))

    def test_id_repetido_se_rechaza(self):
        self.nuevo()
        self.assertNotEqual(self.run_l("nuevo", "j1", "x", "luna", "a:1:b", ok=False).returncode, 0)

if __name__ == "__main__": unittest.main()
