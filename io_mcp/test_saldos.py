"""Pruebas de io_saldos (io_mcp/server.py). Sin red: _http se simula. Ejecutar: python3 -I io_mcp/test_saldos.py"""
import importlib.util, json, os, tempfile, unittest, urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("server", os.path.join(HERE, "server.py"))
server = importlib.util.module_from_spec(spec); spec.loader.exec_module(server)
K = "3viXtQEuj9Q5QNRvvWDQ3vBUPZYnk5Z7eAZxxZPrcgyJwX8fWY"; L = "4LkGNzs5BJpFGT9prLsvN4F2bWFLdhExwfiwJNj74gFvNFEq31"

def proxy(micro): return json.dumps({"currentBalance": {"accountAmount": str(micro)}}).encode()

class Base(unittest.TestCase):
    def setUp(self):
        self._http, self._file = server._http, server.WALLETS_FILE
        self.tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        self.addCleanup(lambda: (setattr(server, "_http", self._http), setattr(server, "WALLETS_FILE", self._file), os.unlink(self.tmp.name)))
    def wallets(self, lista):
        json.dump({"wallets": lista}, self.tmp); self.tmp.close(); server.WALLETS_FILE = self.tmp.name
    def datos(self, texto):
        return json.loads(texto.split("\n", 1)[1].rsplit("\n", 1)[0])

class Direcciones(unittest.TestCase):
    def test_validas(self): self.assertTrue(server.dir_valida(K) and server.dir_valida(L))
    def test_errata_se_rechaza(self):
        self.assertFalse(server.dir_valida(K[:-1] + ("A" if K[-1] != "A" else "B")))
    def test_basura_se_rechaza(self):
        for x in ("", "0OIl", "x" * 200, None, 123): self.assertFalse(server.dir_valida(x))

class Saldos(Base):
    def test_saldo_con_seis_decimales_y_total(self):
        self.wallets([{"name": "lilith", "rol": "CTO", "address": L}, {"name": "k", "rol": "h", "address": K}])
        server._http = lambda req: proxy(19_994_830_606 if L in req.full_url else 5_000_000)
        d = self.datos(server.io_saldos({}))
        self.assertEqual([f["saldo_ccd"] for f in d["wallets"]], ["19994.830606", "5.000000"])
        self.assertEqual(d["total_ccd"], "19999.830606")
    def test_sin_wallet_no_toca_la_red(self):
        self.wallets([{"name": "linder", "address": None}])
        def boom(req): raise AssertionError("no debia consultar")
        server._http = boom
        self.assertEqual(self.datos(server.io_saldos({}))["wallets"][0]["estado"], "sin_wallet")
    def test_direccion_invalida_no_toca_la_red(self):
        self.wallets([{"name": "x", "address": K[:-1] + "1"}])
        server._http = lambda req: (_ for _ in ()).throw(AssertionError("no debia consultar"))
        self.assertEqual(self.datos(server.io_saldos({}))["wallets"][0]["estado"], "direccion_invalida")
    def test_cuenta_inexistente_y_error_de_red(self):
        self.wallets([{"name": "a", "address": K}, {"name": "b", "address": L}])
        def f(req):
            if K in req.full_url: return json.dumps({}).encode()
            raise urllib.error.HTTPError(req.full_url, 500, "x", {}, None)
        server._http = f
        e = [x["estado"] for x in self.datos(server.io_saldos({}))["wallets"]]
        self.assertEqual(e, ["no existe en testnet", "error HTTP 500"])
    def test_filtra_por_nombre(self):
        self.wallets([{"name": "a", "address": K}, {"name": "b", "address": L}]); server._http = lambda r: proxy(1_000_000)
        self.assertEqual([f["nombre"] for f in self.datos(server.io_saldos({"nombre": "b"}))["wallets"]], ["b"])
    def test_nombre_invalido_o_inexistente_es_error(self):
        self.wallets([{"name": "a", "address": K}])
        for n in ("../x", "A b", 5, "z" * 41): self.assertIsInstance(server.io_saldos({"nombre": n}), server.Err)
        self.assertIsInstance(server.io_saldos({"nombre": "nadie"}), server.Err)
    def test_solo_consulta_el_host_fijo(self):
        self.wallets([{"name": "a", "address": K}]); vistos = []
        server._http = lambda req: (vistos.append(req.full_url), proxy(1))[1]; server.io_saldos({})
        self.assertTrue(all(u.startswith("https://wallet-proxy.testnet.concordium.com/v0/accBalance/") for u in vistos))

class Archivo(unittest.TestCase):
    def test_el_archivo_del_repo_es_valido(self):
        with open(server.WALLETS_FILE, encoding="utf-8") as f: ws = json.load(f)["wallets"]
        nombres = [w["name"] for w in ws]; self.assertEqual(len(nombres), len(set(nombres)))
        for w in ws:
            if w["address"]: self.assertTrue(server.dir_valida(w["address"]), w["name"])
    def test_sin_llaves_ni_semillas(self):
        with open(server.WALLETS_FILE, encoding="utf-8") as f: t = f.read().lower()
        for palabra in ("seed", "semilla ", "private", "secret", "mnemonic", "sk_live"): self.assertNotIn(palabra, t)
    def test_herramienta_listada_como_solo_lectura(self):
        import subprocess, sys
        p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "server.py")], input='{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n', capture_output=True, text=True, timeout=30)
        t = {x["name"]: x for x in json.loads(p.stdout.splitlines()[0])["result"]["tools"]}
        self.assertTrue(t["io_saldos"]["annotations"]["readOnlyHint"]); self.assertIn("io_check_badge", t)

if __name__ == "__main__": unittest.main()
