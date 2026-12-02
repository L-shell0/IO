"""Ejecuta test_ccd_payload.js con node (se omite si node no esta instalado)."""
import os, shutil, subprocess, unittest
JS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test_ccd_payload.js")
class TestPayloadJS(unittest.TestCase):
    @unittest.skipIf(shutil.which("node") is None, "node no instalado")
    def test_node(self):
        r = subprocess.run(["node", JS], capture_output=True, text=True); self.assertEqual(r.returncode, 0, r.stderr); self.assertIn("ok", r.stdout)
if __name__ == "__main__": unittest.main()
