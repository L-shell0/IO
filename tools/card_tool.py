#!/usr/bin/env python3
"""Prepare agent cards and unsigned signing jobs for a CIS-8004 registry (testnet).

Nothing is signed, deployed or sent. Agents and accounts come from tools/config.json (not tracked).

  card_tool.py register <agent>            card for that account + job 1 (register)
  card_tool.py finalize <agent> <token_id> card with the token + job 2 (setAgentURI, with card hash)
"""
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CHAIN = "ccd:4221332d34e1694168c2a0c0b3fd0f27"
REGISTRY = 12802
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def token_address(token_id, index=REGISTRY):
    """CIS-2 token address, base58check of: 02 | index (LEB128) | subindex | token id (8 bytes LE)."""
    leb = bytearray()
    while True:
        byte, index = index & 0x7F, index >> 7
        leb.append(byte | (0x80 if index else 0))
        if not index:
            break
    body = bytes([2]) + bytes(leb) + b"\x00" + token_id.to_bytes(8, "little")
    body += hashlib.sha256(hashlib.sha256(body).digest()).digest()[:4]
    number, text = int.from_bytes(body, "big"), ""
    while number:
        number, digit = divmod(number, 58)
        text = ALPHABET[digit] + text
    return text


def badge(card):
    for extension in card["capabilities"]["extensions"]:
        if "concordium-badge" in extension["uri"]:
            return extension["params"]
    raise SystemExit("the card has no Concordium badge extension")


def write(path, data):
    """Write JSON and return the SHA-256 of the exact bytes on disk."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    raw = (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode()
    with open(path, "wb") as handle:
        handle.write(raw)
    return hashlib.sha256(raw).digest()


def load(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def job(name, sender, method, parameters):
    with open(os.path.join(HERE, "cis8004.schema.b64"), encoding="ascii") as handle:
        schema = handle.read().strip()
    big = lambda value: {"__bigint": str(value)}
    return {"id": name, "sender": sender, "type": 2,
            "payload": {"amount": {"microCcdAmount": big(0)},
                        "address": {"index": big(REGISTRY), "subindex": big(0)},
                        "receiveName": "CIS-8004." + method,
                        "maxContractExecutionEnergy": big(30000)},
            "parameters": parameters, "schema": schema}


def register(agent, source, account, out):
    card = load(source)
    params = badge(card)
    params["owner"]["account"] = params["agentWallet"] = f"{CHAIN}:{account}"
    verification = params["verification"]
    verification["verifyUrl"] = verification["verifyUrl"].rsplit("/", 1)[0] + "/" + account
    write(os.path.join(out, "card.json"), card)
    write(os.path.join(out, "job.register.json"), job(
        f"register-{agent}", account, "register",
        {"agent_uri": {"Some": [card["url"]]}, "metadata_hash": {"None": []},
         "external_reference": {"None": []}, "initial_metadata": []}))


def finalize(agent, token_id, out):
    path = os.path.join(out, "card.json")
    card = load(path)
    params = badge(card)
    address = token_address(token_id)
    params["tokenAddress"] = f"{CHAIN}/cis-2:{address}"
    verification = params["verification"]
    verification["verifyUrl"] = verification["verifyUrl"].rsplit("/", 1)[0] + "/" + address
    card["registrations"] = [{"agentId": token_id, "agentRegistry": f"{CHAIN}:{REGISTRY}.0"}]
    digest = write(path, card)
    sender = params["owner"]["account"].rsplit(":", 1)[1]
    write(os.path.join(out, "job.seturi.json"), job(
        f"seturi-{agent}", sender, "setAgentURI",
        {"token_id": token_id.to_bytes(8, "little").hex(), "agent_uri": {"Some": [card["url"]]},
         "metadata_hash": {"Some": [list(digest)]}}))
    return digest.hex()


def main(args):
    if len(args) < 2 or args[0] not in ("register", "finalize"):
        raise SystemExit(__doc__)
    agent = args[1]
    config = load(os.path.join(HERE, "config.json"))["agents"]
    if agent not in config:
        raise SystemExit(f"unknown agent: {agent}")
    out = os.path.join(HERE, "out", agent)
    if args[0] == "register" and len(args) == 2:
        register(agent, config[agent]["card"], config[agent]["account"], out)
        print("written:", out)
    elif args[0] == "finalize" and len(args) == 3:
        print("card sha256:", finalize(agent, int(args[2]), out))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
