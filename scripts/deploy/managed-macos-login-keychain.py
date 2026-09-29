"""One-time unlock for an existing managed auto-login account; never reset credentials.

Run in the GUI audit session: sudo launchctl asuser <console-uid> python3 <this-file>.
An SSH audit session has a separate unlock state; bootstrap supplies the GUI context.
"""
import ctypes
import json
import os
import plistlib
import pwd
import stat
from pathlib import Path


def decode_autologin_credential(encoded):
    if not encoded or len(encoded) > 4096 or len(encoded) % 12:
        raise ValueError('Invalid existing auto-login credential file')
    mask = bytes.fromhex('7d895223d2bcddeaa3b91f')
    decoded = bytes(value ^ mask[index % len(mask)] for index, value in enumerate(encoded))
    if b'\0' not in decoded or not decoded.split(b'\0', 1)[0]:
        raise ValueError('Invalid existing auto-login credential format')
    return decoded.split(b'\0', 1)[0]


def unlock_existing_login_keychain():
    if os.geteuid() != 0:
        raise RuntimeError('Run this one-time managed bootstrap check with sudo')
    config = Path('/Library/Preferences/com.apple.loginwindow.plist')
    login = plistlib.loads(config.read_bytes()).get('autoLoginUser') if config.exists() else None
    if not login:
        return {'status': 'skipped', 'reason': 'Automatic login is not configured'}
    user = pwd.getpwnam(login)
    if user.pw_uid < 501 or os.stat('/dev/console').st_uid != user.pw_uid:
        raise RuntimeError('Automatic-login account must match the active GUI account')
    keychain = Path(user.pw_dir) / 'Library/Keychains/login.keychain-db'
    if keychain.is_symlink() or not keychain.is_file():
        raise RuntimeError('Existing regular login keychain required; refusing replacement')
    credential_file = Path('/etc/kcpassword')
    info = credential_file.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0:
        raise RuntimeError('Existing root-owned auto-login credential required')
    password = decode_autologin_credential(credential_file.read_bytes())
    # The credential stays in this process, never argv, environment, logs or a new file.
    os.setgroups([])
    os.setgid(user.pw_gid)
    os.setuid(user.pw_uid)
    security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
    security.SecKeychainOpen.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)]
    security.SecKeychainOpen.restype = ctypes.c_int32
    security.SecKeychainGetStatus.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
    security.SecKeychainGetStatus.restype = ctypes.c_int32
    security.SecKeychainUnlock.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_bool]
    security.SecKeychainUnlock.restype = ctypes.c_int32
    security.SecKeychainSetUserInteractionAllowed(False)
    ref = ctypes.c_void_p()
    code = security.SecKeychainOpen(os.fsencode(keychain), ctypes.byref(ref))
    if code:
        raise RuntimeError(f'Login keychain open failed (OSStatus {code})')
    state = ctypes.c_uint32()
    code = security.SecKeychainGetStatus(ref, ctypes.byref(state))
    if code:
        raise RuntimeError(f'Login keychain status failed (OSStatus {code})')
    already_unlocked = bool(state.value & 1)
    if not already_unlocked:
        code = security.SecKeychainUnlock(ref, len(password), ctypes.c_char_p(password), True)
        if code:
            raise RuntimeError(f'Existing auto-login credential could not unlock login keychain (OSStatus {code}); credentials preserved')
    code = security.SecKeychainGetStatus(ref, ctypes.byref(state))
    if code or not state.value & 1:
        raise RuntimeError('Login keychain did not verify as unlocked')
    return {'status': 'already_unlocked' if already_unlocked else 'unlocked', 'verified': True}


if __name__ == '__main__':
    try:
        print(json.dumps(unlock_existing_login_keychain()))
    except (RuntimeError, ValueError, OSError, KeyError) as error:
        print(json.dumps({'status': 'failed', 'error': str(error)}))
        raise SystemExit(1)
