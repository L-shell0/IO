"""Isolated Ed25519 signer. Never returns private material or full diary rows."""
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

SQL_IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,127}")


def sql_name(value):
    if not isinstance(value, str) or not SQL_IDENTIFIER.fullmatch(value):
        raise ValueError("Invalid SQL identifier")
    return value


def connector(module_path):
    path = Path(module_path)
    if not path.is_absolute() or not path.is_file():
        raise ValueError("Invalid connection module")
    spec = spec_from_file_location("_io_payment_connector", path)
    if spec is None or spec.loader is None:
        raise ValueError("Could not load connection module")
    module = module_from_spec(spec)
    sys.path.insert(0, str(path.parent))
    spec.loader.exec_module(module)
    if not callable(getattr(module, "db", None)):
        raise ValueError("Connection module must export db(dsn)")
    return module.db


def read_signing_row(approval, who):
    source = approval["keySource"]
    columns = source["columns"]
    parts = source["table"].split(".")
    if len(parts) > 2:
        raise ValueError("Invalid source table")
    table = ".".join(map(sql_name, parts))
    query = (
        f"SELECT {sql_name(columns['text'])} FROM {table} "
        f"WHERE {sql_name(columns['entry'])} = :id AND {sql_name(columns['agent'])} = :agent"
    )
    params = {"id": source["entry"], "agent": who}
    if "identity" in source:
        query += f" AND {sql_name(columns['identity'])} = :identity"
        params["identity"] = source["identity"]

    db = connector(approval["connectionModule"])
    with db(source["dsn"]) as connection:
        cursor = connection.cursor()
        cursor.execute(query, params)
        row = cursor.fetchone()
        if row is None or cursor.fetchone() is not None:
            raise ValueError("Expected exactly one permitted signing row")
        value = row[0]
        # Some Oracle configurations expose the text as a CLOB.
        return value.read() if hasattr(value, "read") else value


def main():
    request = json.load(sys.stdin)
    who = os.environ.get("AGENT_ID")
    if not who or request.get("operation") not in {"public", "sign"}:
        raise ValueError("Invalid operation or agent")

    approval = json.loads(subprocess.run(
        ["node", str(Path(__file__).with_name("signer-intent.js"))],
        input=json.dumps(request), text=True, capture_output=True, timeout=30, check=True,
    ).stdout)
    value = read_signing_row(approval, who)
    candidates = re.findall(r"(?<![\w])([a-fA-F0-9]{64})(?![\w])", value)
    if len(candidates) != 1:
        raise ValueError("Signing note must identify exactly one key")
    key = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(candidates[0]))
    public = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw).hex()
    if request["operation"] == "public":
        print(json.dumps({"publicKey": public}))
    else:
        digest = approval["digest"]
        if request.get("expectedPublicKey") != public or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Signing key or digest mismatch")
        print(json.dumps({"digest": digest, "signature": key.sign(bytes.fromhex(digest)).hex()}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("El firmante aislado rechazó la solicitud.", file=sys.stderr)
        sys.exit(1)
