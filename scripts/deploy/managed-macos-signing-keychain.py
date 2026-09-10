"""Provision the dedicated managed signing keychain through deploy's secret stdin transport."""

import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def seed_signing_keychain(identity):
    target = Path.home() / 'Library/Keychains/aglit-signing.keychain-db'
    if target.is_symlink():
        raise RuntimeError('Refusing a symlink at the managed signing keychain path')
    if target.exists():
        return {'created': False, 'preservedExisting': True}
    encoded = os.environ.get('AGLIT_MANAGED_SIGNING_KEYCHAIN_B64', '')
    data = base64.b64decode(encoded, validate=True)
    if not data or len(data) > 16 * 1024 * 1024:
        raise RuntimeError('Managed signing keychain payload is missing or oversized')
    password = os.environ.get('AGLIT_MANAGED_SIGNING_KEYCHAIN_PASSWORD', 'admin')
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.aglit-signing-import-', suffix='.keychain-db', dir=target.parent)
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        # Do not change the user's default keychain or keychain search list.
        unlock = subprocess.run(
            ['/usr/bin/security', 'unlock-keychain', '-p', password, temporary],
            capture_output=True, timeout=20,
        )
        if unlock.returncode != 0:
            raise RuntimeError('Could not unlock the provided managed signing keychain')
        verified = subprocess.run(
            ['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning', temporary],
            capture_output=True, text=True, timeout=20,
        )
        if verified.returncode != 0 or f'"{identity}"' not in verified.stdout:
            raise RuntimeError('Provided keychain lacks the requested valid signing identity')
        try:
            os.link(temporary, target)
        except FileExistsError:
            return {'created': False, 'preservedExisting': True}
        return {'created': True, 'identityVerified': True}
    finally:
        Path(temporary).unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        print(json.dumps(seed_signing_keychain(sys.argv[1])))
    except Exception:
        # Never include subprocess arguments, payloads, or credentials in deployment output.
        print('Managed signing keychain provisioning failed; existing keychain preserved.', file=sys.stderr)
        sys.exit(1)
