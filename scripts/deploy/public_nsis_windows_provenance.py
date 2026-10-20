"""One immutable public plugin in the Windows NSIS outer-installer role."""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re


MEMBER = '$PLUGINSDIR/StdUtils.dll'
FILE_BYTES = 102400
_PACKET_SHA256 = 'cc32874ba99c6584058787b2874a5a947bc1f9c4061eeb03f630d225fc72baff'


class ProofUnavailable(Exception):
    pass


def _need(value):
    if not value:
        raise ProofUnavailable('public-windows-nsis-proof-unavailable')


def _unique(pairs):
    result = {}
    for key, value in pairs:
        _need(key not in result)
        result[key] = value
    return result


@lru_cache(maxsize=1)
def packet():
    try:
        raw = Path(__file__).with_name('public-nsis-windows-provenance.json').read_bytes()
        _need(0 < len(raw) <= 16384 and hashlib.sha256(raw).hexdigest() == _PACKET_SHA256)
        value = json.loads(raw, object_pairs_hook=_unique)
        _need(type(value) is dict and set(value) == {'kind', 'builder', 'source', 'file'}
              and value['kind'] == 'aglit-public-windows-nsis-outer-v1'
              and value['builder']['package'] == 'app-builder-lib'
              and value['builder']['version'] == '26.15.3'
              and value['file']['member'] == MEMBER
              and value['file']['sourceMember'] == 'plugins/x86-unicode/StdUtils.dll'
              and type(value['file']['bytes']) is int and value['file']['bytes'] == FILE_BYTES)
        return value
    except ProofUnavailable:
        raise
    except Exception:
        raise ProofUnavailable('public-windows-nsis-proof-unavailable') from None


def applies(name, platform):
    # The scanner invokes this helper only for extracted NSIS outer members.
    # It is deliberately absent from the generic ZIP/ASAR vendor registry.
    return platform == 'win' and name == MEMBER


def admitted_bytes(name, length, sha256, platform, source_lock):
    try:
        _need(applies(name, platform) and type(length) is int and length == FILE_BYTES
              and type(source_lock) is bytes and 0 < len(source_lock) <= 4 * 1024**2)
        value = packet()
        text = source_lock.decode('utf-8', errors='strict')
        # Accept only the existing committed pnpm scalar + inline SRI shape.
        # Duplicate/alternate target-package keys cannot supply this proof.
        headers = re.findall(r"^  ('?)app-builder-lib@26\.15\.3\1:\n", text, re.M)
        matches = re.findall(r"^  ('?)app-builder-lib@26\.15\.3\1:\n"
                             r"    resolution: \{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\}\n",
                             text, re.M)
        _need(len(headers) == len(matches) == 1
              and matches[0][1] == value['builder']['integrity']
              and type(sha256) is str and sha256 == value['file']['sha256'])
        return length
    except ProofUnavailable:
        raise
    except Exception:
        raise ProofUnavailable('public-windows-nsis-proof-unavailable') from None
