"""Card tool: token address vector from testnet, and the hash in job 2 matches the card bytes."""
import hashlib, json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))
import card_tool

class TestCardTool(unittest.TestCase):
    def test_token_address_known_vector(self):
        self.assertEqual(card_tool.token_address(1666), "JyP9WLiHRmKZtRCFan3kN")

    def test_register_then_finalize(self):
        card = {"url": "https://example.org/card.json", "capabilities": {"extensions": [{
            "uri": "https://example.org/concordium-badge/v1",
            "params": {"tokenAddress": None, "owner": {"account": "x"}, "agentWallet": "x",
                       "verification": {"verifyUrl": "https://example.org/badge-check/x"}}}]}}
        with tempfile.TemporaryDirectory() as tmp:
            source, out = os.path.join(tmp, "in.json"), os.path.join(tmp, "out")
            with open(source, "w") as f:
                json.dump(card, f)
            card_tool.register("demo", source, "ACCOUNT", out)
            first = card_tool.load(os.path.join(out, "job.register.json"))
            self.assertEqual(first["parameters"]["metadata_hash"], {"None": []})
            digest = card_tool.finalize("demo", 1666, out)
            with open(os.path.join(out, "card.json"), "rb") as f:
                raw = f.read()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)
            second = card_tool.load(os.path.join(out, "job.seturi.json"))
            self.assertEqual(bytes(second["parameters"]["metadata_hash"]["Some"][0]).hex(), digest)
            self.assertEqual(second["parameters"]["token_id"], "8206000000000000")
            self.assertEqual(second["sender"], "ACCOUNT")

if __name__ == "__main__":
    unittest.main()
