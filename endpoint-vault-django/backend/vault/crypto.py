"""AES-256-GCM encryption for saved endpoint passwords.

Key: VAULT_KEY env (64 hex chars) or DATA_DIR/vault.key (created on first run).
Back up the key together with the database – without it passwords can't be decrypted.
"""
import base64
import os
import secrets

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from django.conf import settings


def _load_key() -> bytes:
    if os.environ.get("VAULT_KEY"):
        key = bytes.fromhex(os.environ["VAULT_KEY"])
        if len(key) != 32:
            raise RuntimeError("VAULT_KEY must be 64 hex characters (32 bytes).")
        return key
    f = settings.DATA_DIR / "vault.key"
    if not f.exists():
        f.write_text(secrets.token_hex(32))
        try:
            f.chmod(0o600)
        except OSError:
            pass
        print(f"Generated encryption key {f}  <-- BACK THIS FILE UP")
    return bytes.fromhex(f.read_text().strip())


_aes = None


def _cipher():
    global _aes
    if _aes is None:
        _aes = AESGCM(_load_key())
    return _aes


def encrypt(text: str) -> str:
    if not text:
        return ""
    nonce = os.urandom(12)
    ct = _cipher().encrypt(nonce, text.encode("utf-8"), None)
    return "v1." + base64.b64encode(nonce).decode() + "." + base64.b64encode(ct).decode()


def decrypt(blob: str) -> str:
    if not blob:
        return ""
    _, nonce, ct = blob.split(".")
    return _cipher().decrypt(base64.b64decode(nonce), base64.b64decode(ct), None).decode("utf-8")
