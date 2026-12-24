"""Makes the ADMIN_LOCK line for web/js/config.js: the address of the owner's dashboard (modal_app.admin_api), encrypted
with a key made from the owner's e-mail. The site tries to open it with the signed-in user's address; only the owner's
opens it, so neither the e-mail nor the address is readable in the public repository or by other visitors.

This only hides the link. What protects the data is the check in cloud/admin_stats.py: the address answers nobody but
the owner's own Google sign-in.

  python cloud/make_admin_lock.py you@example.com https://<workspace>--majja3d-admin.modal.run
Needs:  pip install cryptography"""
import base64, hashlib, os, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SALT, ROUNDS = b"majja3d-admin-v1", 150_000      # the same two values are in web/js/admin.js


def lock(email, url, iv=None):
    key = hashlib.pbkdf2_hmac("sha256", email.strip().lower().encode(), SALT, ROUNDS, 32)
    iv = iv or os.urandom(12)
    return base64.urlsafe_b64encode(iv + AESGCM(key).encrypt(iv, url.strip().encode(), None)).decode().rstrip("=")


def unlock(email, token):
    raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
    key = hashlib.pbkdf2_hmac("sha256", email.strip().lower().encode(), SALT, ROUNDS, 32)
    return AESGCM(key).decrypt(raw[:12], raw[12:], None).decode()


if __name__ == "__main__":
    if len(sys.argv) != 3 or "@" not in sys.argv[1] or not sys.argv[2].startswith("http"):
        raise SystemExit(__doc__)
    print(f'export const ADMIN_LOCK = "{lock(sys.argv[1], sys.argv[2])}";')
