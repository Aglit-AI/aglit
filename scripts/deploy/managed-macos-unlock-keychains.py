"""Unlock existing managed keychains using secret stdin and Apple's native API."""
import ctypes
import json
import os
from pathlib import Path
import stat
import sys


def unlock(items):
    security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
    core = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    security.SecKeychainSetUserInteractionAllowed.argtypes = [ctypes.c_bool]
    security.SecKeychainSetUserInteractionAllowed.restype = ctypes.c_int32
    security.SecKeychainOpen.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)]
    security.SecKeychainOpen.restype = ctypes.c_int32
    security.SecKeychainUnlock.argtypes = [ctypes.c_void_p, ctypes.c_uint32,
                                         ctypes.c_void_p, ctypes.c_bool]
    security.SecKeychainUnlock.restype = ctypes.c_int32
    core.CFRelease.argtypes = [ctypes.c_void_p]
    core.CFRelease.restype = None
    # This process only unlocks the requested existing keychains. A locked or
    # denied key stays denied; signing retains the original key-item controls.
    if security.SecKeychainSetUserInteractionAllowed(False) != 0:
        raise RuntimeError('Native keychain interaction policy unavailable')
    results = []
    for item in items:
        reference = ctypes.c_void_p()
        status = security.SecKeychainOpen(os.fsencode(item['path']), ctypes.byref(reference))
        if status != 0 or not reference.value:
            raise RuntimeError('Existing keychain unavailable')
        credential = ctypes.create_string_buffer(item['password'].encode('utf-8'))
        try:
            status = security.SecKeychainUnlock(reference, len(credential) - 1, credential, True)
        finally:
            ctypes.memset(credential, 0, len(credential))
            core.CFRelease(reference)
        results.append({'keychain': Path(item['path']).name, 'unlocked': status == 0})
        if status != 0:
            break
    return results


def main():
    payload = sys.stdin.buffer.read(65537)
    if len(payload) > 65536:
        raise RuntimeError('Oversized credential input')
    items = json.loads(payload)
    allowed = Path.home() / 'Library/Keychains'
    if not isinstance(items, list) or not 1 <= len(items) <= 2:
        raise RuntimeError('Invalid keychain request')
    for item in items:
        if not isinstance(item, dict) or set(item) != {'path', 'password'}:
            raise RuntimeError('Invalid keychain request')
        keychain = Path(item['path'])
        metadata = keychain.lstat()
        if (keychain.parent != allowed or not stat.S_ISREG(metadata.st_mode) or
                metadata.st_uid != os.getuid() or metadata.st_nlink != 1):
            raise RuntimeError('Invalid existing keychain path')
        password = item['password']
        if (not isinstance(password, str) or not 0 < len(password.encode('utf-8')) <= 255 or
                any(character in password for character in '\n\r\x00')):
            raise RuntimeError('Invalid keychain credential')
    results = unlock(items)
    if len(results) != len(items) or not all(item['unlocked'] for item in results):
        raise RuntimeError('Existing keychain unlock failed')
    # Native APIs may initialize Objective-C/XPC state. Exit without spawning
    # children; the original deploy process remains the owner of actual signing.
    print(json.dumps(results))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Managed keychain unlock failed; credentials and keychain access controls preserved.', file=sys.stderr)
        sys.exit(1)
