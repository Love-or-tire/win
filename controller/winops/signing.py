"""Ký lệnh điều khiển bằng RSA-2048 (PKCS#1 v1.5 + SHA-256).

Chỉ máy controller giữ private key (file 600 trong ~/.config/winops/).
Windows Agent chỉ cần public key (XML) — lệnh không có chữ ký hợp lệ bị bỏ qua,
nên lộ bot token cũng không điều khiển được đàn máy.
"""

from __future__ import annotations

import base64
import os
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

CMD_PREFIX = "[WINOPS:CMD]"


def key_path() -> Path:
    env = os.environ.get("WINOPS_CMD_SIGNING_KEY")
    return Path(env).expanduser() if env else Path.home() / ".config" / "winops" / "cmd_signing_key.pem"


def load_or_create_private_key():
    path = key_path()
    if path.exists():
        return serialization.load_pem_private_key(path.read_bytes(), password=None)
    path.parent.mkdir(parents=True, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    path.write_bytes(pem)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return key


def _b64_uint(value: int) -> str:
    length = max(1, (value.bit_length() + 7) // 8)
    return base64.b64encode(value.to_bytes(length, "big")).decode("ascii")


def public_key_xml(key=None) -> str:
    key = key or load_or_create_private_key()
    numbers = key.public_key().public_numbers()
    return (
        "<RSAKeyValue>"
        f"<Modulus>{_b64_uint(numbers.n)}</Modulus>"
        f"<Exponent>{_b64_uint(numbers.e)}</Exponent>"
        "</RSAKeyValue>"
    )


def sign_text(text: str, key=None) -> str:
    key = key or load_or_create_private_key()
    signature = key.sign(text.encode("utf-8"), padding.PKCS1v15(), hashes.SHA256())
    return base64.b64encode(signature).decode("ascii")


def sign_command_content(content: str) -> str:
    """content = '[WINOPS:CMD] {json}' → '[WINOPS:CMD] {json}\\n<sig_b64>'."""
    if not content.startswith(CMD_PREFIX):
        raise ValueError("không phải bản tin lệnh")
    json_text = content[len(CMD_PREFIX):].strip()
    return f"{CMD_PREFIX} {json_text}\n{sign_text(json_text)}"


def verify_command_content(content: str, public_xml: str) -> bool:
    """Dùng cho test: xác minh chữ ký giống phía PowerShell."""
    from cryptography.hazmat.primitives.serialization import load_der_public_key
    from cryptography.hazmat.primitives.asymmetric import rsa as _rsa

    if not content.startswith(CMD_PREFIX):
        return False
    rest = content[len(CMD_PREFIX):].strip()
    if "\n" not in rest:
        return False
    json_text, sig_b64 = rest.rsplit("\n", 1)
    import xml.etree.ElementTree as ET

    root = ET.fromstring(public_xml)
    n = int.from_bytes(base64.b64decode(root.findtext("Modulus")), "big")
    e = int.from_bytes(base64.b64decode(root.findtext("Exponent")), "big")
    pub = _rsa.RSAPublicNumbers(e, n).public_key()
    try:
        pub.verify(base64.b64decode(sig_b64), json_text.strip().encode("utf-8"), padding.PKCS1v15(), hashes.SHA256())
        return True
    except Exception:
        return False
