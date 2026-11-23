"""Restore identified-developer policy only inside an enrolled customer VM.

Uses Apple's native policy engine and standard UI authority selection, not a
documented silent configuration setter. Missing APIs, native errors or failed readback deny
setup. This never creates app exceptions or changes assessment requirements.
"""
import ctypes
import importlib.util
import time
import plistlib
from contextlib import contextmanager
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import sys

PHASE = 'preflight'
NATIVE_ERROR_CODE = None
POLICY_LAYOUT = []
PHASES = {'preflight', 'enrollment', 'sudo', 'native-read', 'native-authorize', 'native-set', 'readback', 'ax-permission', 'ax-layout', 'ax-needs-auth', 'ax-restore', 'ax-context', 'ax-runtime', 'ax-image', 'ax-signature', 'ax-responsibility', 'ax-db-read', 'ax-db-write', 'ax-grant-check', 'ax-trust', 'ax-open', 'ax-pane-pending', 'ax-scroll', 'ax-select', 'ax-action-uncertain', 'ax-selection-pending', 'ax-auth-observe', 'ax-auth-credential', 'ax-auth-submit', 'ax-auth-account-mismatch', 'ax-auth-preferences', 'ax-auth-format', 'ax-auth-directory', 'ax-auth-keychain-metadata', 'ax-auth-keychain', 'ax-auth-enrollment'}


def customer_owner(expected):
    if sys.platform != 'darwin' or subprocess.check_output(
            ['/usr/sbin/sysctl', '-n', 'hw.model']).strip() != b'VirtualMac2,1':
        raise RuntimeError('Original customer VM required')
    account = pwd.getpwuid(501)
    if account.pw_name != 'admin' or account.pw_dir != '/Users/admin':
        raise RuntimeError('Original customer account required')
    root = Path(account.pw_dir) / 'Library/Application Support/Aglit Customer Guest'
    profile = root / 'profile'
    owner_file = profile / 'native-local-owner.json'
    for directory in (root, profile):
        info = directory.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != 501 or
                info.st_mode & 0o077 or directory.resolve() != directory):
            raise RuntimeError('Private customer enrollment required')
    fd = os.open(owner_file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != 501 or before.st_nlink != 1 or
                stat.S_IMODE(before.st_mode) != 0o600 or not 0 < before.st_size <= 4096):
            raise RuntimeError('Private customer enrollment required')
        raw = os.read(fd, 4097)
        after, named = os.fstat(fd), owner_file.lstat()
        stamp = lambda item: (item.st_dev, item.st_ino, item.st_uid, item.st_gid, item.st_mode,
                              item.st_nlink, item.st_size, item.st_mtime_ns, item.st_ctime_ns)
        if stamp(after) != stamp(before) or stamp(named) != stamp(before):
            raise RuntimeError('Customer enrollment changed')
    finally:
        os.close(fd)
    owner = json.loads(raw)
    if (set(owner) != {'kind', 'installationId', 'hostBinding', 'vmId', 'enrollmentRevision', 'guestUid'} or
            owner['kind'] != 'customer-local-guest-owner-v1' or owner['guestUid'] != 501 or
            not isinstance(owner['vmId'], str) or not owner['vmId'].startswith('aglit-') or
            any(c not in 'aglit-0123456789abcdef' for c in owner['vmId']) or
            any(owner[key] != value for key, value in expected.items())):
        raise RuntimeError('Original customer enrollment required')
    return raw


def valid_policy_layout(controls):
    return (isinstance(controls, list) and len(controls) <= 8 and all(
        isinstance(row, dict) and set(row) == {'role', 'label', 'value'} and all(
            isinstance(value, str) and len(value) <= 120 and not any(ord(c) < 32 for c in value)
            for value in row.values()) for row in controls))


@contextmanager
def verified_customer_password(core, expected):
    """Reuse the enrolled guest's rotated auto-login credential in root memory."""
    global PHASE, NATIVE_ERROR_CODE
    PHASE = 'ax-auth-credential'
    if os.getuid() != 0 or os.geteuid() != 0 or os.stat('/dev/console').st_uid != 501:
        raise RuntimeError('Original customer GUI account required')
    owner = customer_owner(expected)
    account = pwd.getpwuid(501)
    keychain_path = Path(account.pw_dir) / 'Library' / 'Keychains' / 'login.keychain-db'
    def read_owned(path, uid, maximum, private=False, metadata_only=False):
        file = Path(path)
        if file.resolve() != file:
            raise RuntimeError('Original credential path required')
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            before = os.fstat(fd)
            if (not stat.S_ISREG(before.st_mode) or before.st_uid != uid or before.st_nlink != 1 or
                    before.st_mode & (0o077 if private else 0o022) or not 0 < before.st_size <= maximum):
                raise RuntimeError('Protected original credential required')
            if metadata_only:
                return None
            data = bytearray(before.st_size)
            if os.readv(fd, [data]) != before.st_size:
                raise RuntimeError('Original credential changed')
            after, named = os.fstat(fd), file.lstat()
            stamp = lambda item: (item.st_dev, item.st_ino, item.st_uid, item.st_gid, item.st_mode,
                                  item.st_nlink, item.st_size, item.st_mtime_ns, item.st_ctime_ns)
            if stamp(after) != stamp(before) or stamp(named) != stamp(before):
                raise RuntimeError('Original credential changed')
            return data
        finally:
            os.close(fd)
    PHASE = 'ax-auth-preferences'
    login = read_owned('/Library/Preferences/com.apple.loginwindow.plist', 0, 16384)
    if plistlib.loads(login).get('autoLoginUser') != 'admin':
        raise RuntimeError('Original automatic login required')
    encoded = read_owned('/private/etc/kcpassword', 0, 1024, private=True)
    decoded = bytearray(len(encoded))
    secret = node = record = keychain = None
    references = []
    try:
        PHASE = 'ax-auth-format'
        if len(encoded) % 12:
            raise RuntimeError('Original automatic login format required')
        mask = bytes.fromhex('7d895223d2bcddeaa3b91f')
        for index, value in enumerate(encoded):
            decoded[index] = value ^ mask[index % len(mask)]
        length = decoded.index(0)
        allowed = b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
        if decoded[:length] != b'admin' and (length != 43 or any(decoded[index] not in allowed for index in range(length))):
            raise RuntimeError('Existing rotated customer credential required')
        core.CFStringCreateWithBytesNoCopy.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_long,
                                                     ctypes.c_uint32, ctypes.c_bool, ctypes.c_void_p]
        core.CFStringCreateWithBytesNoCopy.restype = ctypes.c_void_p
        buffer = (ctypes.c_ubyte * len(decoded)).from_buffer(decoded)
        secret = core.CFStringCreateWithBytesNoCopy(None, buffer, length, 0x0600, False,
                                                  ctypes.c_void_p.in_dll(core, 'kCFAllocatorNull'))
        if not secret:
            raise RuntimeError('Native customer credential unavailable')
        PHASE = 'ax-auth-directory'
        directory = ctypes.CDLL('/System/Library/Frameworks/OpenDirectory.framework/OpenDirectory')
        directory.ODNodeCreateWithNodeType.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)]
        directory.ODNodeCreateWithNodeType.restype = ctypes.c_void_p
        directory.ODNodeCopyRecord.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
        directory.ODNodeCopyRecord.restype = ctypes.c_void_p
        directory.ODRecordVerifyPassword.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
        directory.ODRecordVerifyPassword.restype = ctypes.c_bool
        directory.ODRecordAuthenticationAllowed.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
        directory.ODRecordAuthenticationAllowed.restype = ctypes.c_bool
        def checked(call):
            global NATIVE_ERROR_CODE
            error = ctypes.c_void_p()
            result = call(ctypes.byref(error))
            try:
                if error.value:
                    NATIVE_ERROR_CODE = core.CFErrorGetCode(error)
                if not result or error.value:
                    raise RuntimeError('Existing customer account verification failed')
                return result
            finally:
                if error.value:
                    core.CFRelease(error)
        session = ctypes.c_void_p.in_dll(directory, 'kODSessionDefault')
        node = checked(lambda error: directory.ODNodeCreateWithNodeType(None, session, 0x2200, error))
        admin = core.CFStringCreateWithCString(None, b'admin', 0x08000100)
        references.append(admin)
        users = ctypes.c_void_p.in_dll(directory, 'kODRecordTypeUsers')
        record = checked(lambda error: directory.ODNodeCopyRecord(node, users, admin, None, error))
        checked(lambda error: directory.ODRecordVerifyPassword(record, secret, error))
        checked(lambda error: directory.ODRecordAuthenticationAllowed(record, error))
        # Verify the existing keychain with the same credential; never lock,
        # reset, rotate it or alter its access controls.
        PHASE = 'ax-auth-keychain-metadata'
        read_owned(keychain_path, account.pw_uid, 64 * 1024 * 1024, metadata_only=True)
        PHASE = 'ax-auth-keychain'
        security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
        security.SecKeychainOpen.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)]
        security.SecKeychainOpen.restype = ctypes.c_int32
        security.SecKeychainUnlock.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_bool]
        security.SecKeychainUnlock.restype = ctypes.c_int32
        security.SecKeychainSetUserInteractionAllowed.argtypes = [ctypes.c_bool]
        def keychain_checked(status):
            global NATIVE_ERROR_CODE
            if status:
                NATIVE_ERROR_CODE = status
                raise RuntimeError('Existing customer keychain verification failed')
        keychain_checked(security.SecKeychainSetUserInteractionAllowed(False))
        keychain = ctypes.c_void_p()
        keychain_checked(security.SecKeychainOpen(os.fsencode(keychain_path), ctypes.byref(keychain)))
        keychain_checked(security.SecKeychainUnlock(keychain, length, buffer, True))
        PHASE = 'ax-auth-enrollment'
        if customer_owner(expected) != owner:
            raise RuntimeError('Customer enrollment changed')
        yield secret
    finally:
        if keychain and keychain.value:
            core.CFRelease(keychain)
        for reference in (record, node, *references, secret):
            if reference:
                core.CFRelease(reference)
        for data in (encoded, decoded):
            for index in range(len(data)):
                data[index] = 0


def inspect_standard_policy_controls(core, policy_ready, expected):
    """Read only public policy control metadata; never dump account/sidebar data."""
    global PHASE
    PHASE = 'ax-trust'
    ax = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
    ax.AXIsProcessTrusted.restype = ctypes.c_bool
    if not ax.AXIsProcessTrusted():
        raise RuntimeError('Customer policy Accessibility permission unavailable')
    PHASE = 'ax-open'
    app = '/System/Applications/System Settings.app'
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R',
                    '=identifier "com.apple.systempreferences" and anchor apple', app],
                   capture_output=True, check=True)
    previous_settings = subprocess.run(['/usr/bin/pgrep', '-u', '501', '-x', 'System Settings'],
                                       capture_output=True, text=True)
    if previous_settings.returncode not in (0, 1):
        raise RuntimeError('Existing customer Settings ownership unavailable')
    settings_preexisting = previous_settings.returncode == 0
    subprocess.run(['/usr/bin/sudo', '-n', '-u', 'admin', '/usr/bin/open',
                    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension'],
                   capture_output=True, check=True)
    pid = None
    for _ in range(25):
        result = subprocess.run(['/usr/bin/pgrep', '-u', '501', '-x', 'System Settings'], capture_output=True, text=True)
        if result.returncode == 0 and len(result.stdout.split()) == 1:
            pid = int(result.stdout.strip())
            break
        time.sleep(0.2)
    if pid is None:
        raise RuntimeError('Customer policy Settings unavailable')
    def verify_ui_process(owner_pid, executable):
        process = ctypes.CDLL('/usr/lib/libproc.dylib')
        process.proc_pidpath.argtypes = [ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint32]
        process.proc_pidpath.restype = ctypes.c_int32
        image = ctypes.create_string_buffer(4096)
        if (process.proc_pidpath(owner_pid, image, len(image)) <= 0 or
                os.fsdecode(image.value) != executable):
            raise RuntimeError('Original Apple Settings process required')
    verify_ui_process(pid, app + '/Contents/MacOS/System Settings')
    PHASE = 'ax-layout'
    ax.AXUIElementCreateApplication.argtypes = [ctypes.c_int32]
    ax.AXUIElementCreateApplication.restype = ctypes.c_void_p
    ax.AXUIElementCopyAttributeValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    ax.AXUIElementCopyAttributeValue.restype = ctypes.c_int32
    ax.AXUIElementSetAttributeValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
    ax.AXUIElementSetAttributeValue.restype = ctypes.c_int32
    ax.AXUIElementPerformAction.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    ax.AXUIElementPerformAction.restype = ctypes.c_int32
    ax.AXUIElementCopyActionNames.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    ax.AXUIElementCopyActionNames.restype = ctypes.c_int32
    ax.AXUIElementSetMessagingTimeout.argtypes = [ctypes.c_void_p, ctypes.c_float]
    core.CFGetTypeID.argtypes = [ctypes.c_void_p]
    core.CFGetTypeID.restype = ctypes.c_ulong
    core.CFStringGetTypeID.restype = ctypes.c_ulong
    core.CFArrayGetTypeID.restype = ctypes.c_ulong
    core.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_long, ctypes.c_uint32]
    core.CFStringGetCString.restype = ctypes.c_bool
    core.CFArrayGetCount.argtypes = [ctypes.c_void_p]
    core.CFArrayGetCount.restype = ctypes.c_long
    core.CFArrayGetValueAtIndex.argtypes = [ctypes.c_void_p, ctypes.c_long]
    core.CFArrayGetValueAtIndex.restype = ctypes.c_void_p
    core.CFRetain.argtypes = [ctypes.c_void_p]
    core.CFRetain.restype = ctypes.c_void_p
    core.CFHash.argtypes = [ctypes.c_void_p]
    core.CFHash.restype = ctypes.c_ulong
    attributes = {}
    for name in ('AXRole', 'AXTitle', 'AXDescription', 'AXValue', 'AXChildren', 'AXWindows', 'AXIdentifier', 'AXOrientation', 'AXSubrole', 'AXSheets', 'AXCloseButton'):
        attributes[name] = core.CFStringCreateWithCString(None, name.encode(), 0x08000100)

    def copy(element, name):
        value = ctypes.c_void_p()
        return value.value if ax.AXUIElementCopyAttributeValue(element, attributes[name], ctypes.byref(value)) == 0 else None

    def string_value(value):
        buffer = ctypes.create_string_buffer(512)
        if (core.CFGetTypeID(value) == core.CFStringGetTypeID() and
                core.CFStringGetCString(value, buffer, len(buffer), 0x08000100)):
            return buffer.value.decode('utf-8')[:120].replace('\n', ' ').replace('\r', ' ')
        return ''

    def is_secure(element):
        for attribute in ('AXRole', 'AXSubrole'):
            value = copy(element, attribute)
            if value:
                try:
                    if string_value(value) == 'AXSecureTextField':
                        return True
                finally:
                    core.CFRelease(value)
        return False

    def text(element, name):
        if name == 'AXValue' and is_secure(element):
            return ''
        value = copy(element, name)
        if not value:
            return ''
        try:
            return string_value(value)
        finally:
            core.CFRelease(value)

    def action_names(element):
        value = ctypes.c_void_p()
        if ax.AXUIElementCopyActionNames(element, ctypes.byref(value)) or not value.value:
            return ''
        try:
            if core.CFGetTypeID(value) != core.CFArrayGetTypeID():
                return ''
            actions = [string_value(core.CFArrayGetValueAtIndex(value, index))
                       for index in range(min(core.CFArrayGetCount(value), 8))]
            return [action for action in actions if action.startswith('AX') and action[2:].isalpha()]
        finally:
            core.CFRelease(value)

    def scroll_actions(element):
        return ','.join(action_names(element))[:80]

    def normalized(value):
        return ' '.join(value.lower().replace('&', ' and ').split())

    desired = {'app store and known developers', 'app store and identified developers'}
    choices = desired | {'app store'}
    content_path = 'window[0]/AXWindow[0]/AXGroup[0]/AXSplitGroup[3]/AXGroup[0]/AXGroup[0]'

    def perform(element, action):
        global PHASE
        if action not in action_names(element):
            raise RuntimeError('Observed native policy action unavailable')
        name = core.CFStringCreateWithCString(None, action.encode(), 0x08000100)
        try:
            if ax.AXUIElementPerformAction(element, name):
                PHASE = 'ax-action-uncertain'
                raise RuntimeError('Native policy action outcome uncertain')
        finally:
            core.CFRelease(name)

    def menu_choice(control, wanted):
        pending = [(core.CFRetain(control), 0)]
        found = []
        try:
            while pending and len(pending) < 100:
                element, depth = pending.pop(0)
                try:
                    if text(element, 'AXRole') == 'AXMenuItem' and any(
                            normalized(text(element, field)) in wanted for field in ('AXTitle', 'AXDescription', 'AXValue')):
                        found.append(core.CFRetain(element))
                    children = copy(element, 'AXChildren') if depth < 7 else None
                    if children:
                        try:
                            if core.CFGetTypeID(children) == core.CFArrayGetTypeID():
                                for index in range(min(core.CFArrayGetCount(children), 40)):
                                    pending.append((core.CFRetain(core.CFArrayGetValueAtIndex(children, index)), depth + 1))
                        finally:
                            core.CFRelease(children)
                finally:
                    core.CFRelease(element)
            if len(found) != 1:
                return None
            return found.pop()
        finally:
            for element, _ in pending:
                core.CFRelease(element)
            for element in found:
                core.CFRelease(element)

    auth_submitted = False
    def authentication_controls():
        nonlocal auth_submitted
        global PHASE, POLICY_LAYOUT
        PHASE = 'ax-auth-observe'
        owners = [pid]
        result = subprocess.run(['/usr/bin/pgrep', '-x', 'SecurityAgent'], capture_output=True, text=True)
        if result.returncode == 0 and len(result.stdout.split()) == 1:
            agent = '/System/Library/CoreServices/SecurityAgent.app'
            subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R',
                            '=identifier "com.apple.SecurityAgent" and anchor apple', agent], capture_output=True, check=True)
            agent_pid = int(result.stdout.strip())
            verify_ui_process(agent_pid, agent + '/Contents/MacOS/SecurityAgent')
            agent_uid = int(subprocess.check_output(['/bin/ps', '-p', str(agent_pid), '-o', 'uid='], text=True).strip())
            allowed_uids = {0, 501}
            try:
                allowed_uids.add(pwd.getpwnam('_securityagent').pw_uid)
            except KeyError:
                pass
            if agent_uid not in allowed_uids:
                raise RuntimeError('Original Apple authentication owner required')
            owners.append(agent_pid)
        origins = {'Privacy & Security is trying to modify your system settings.',
                   'System Settings is trying to modify your system settings.'}
        for owner_pid in owners:
            target = ax.AXUIElementCreateApplication(owner_pid)
            containers, pending, retained = [], [], []
            try:
                windows = copy(target, 'AXWindows')
                sheets = copy(target, 'AXSheets')
                for collection, direct in ((sheets, True), (windows, False)):
                    if collection:
                        try:
                            if core.CFGetTypeID(collection) == core.CFArrayGetTypeID():
                                for index in range(min(core.CFArrayGetCount(collection), 4)):
                                    item = core.CFRetain(core.CFArrayGetValueAtIndex(collection, index))
                                    retained.append(item)
                                    if direct or owner_pid != pid:
                                        containers.append(item)
                                    else:
                                        pending.append((item, 0))
                        finally:
                            core.CFRelease(collection)
                # Find sheets before walking the large privacy pane. AXSheets
                # is authoritative; AXSheet/AXDialog fallback is window-local.
                seen = set()
                while pending and len(seen) < 80:
                    element, depth = pending.pop(0)
                    identity = core.CFHash(element)
                    if identity in seen:
                        continue
                    seen.add(identity)
                    role, subrole = text(element, 'AXRole'), text(element, 'AXSubrole')
                    if role in ('AXSheet', 'AXDialog') or subrole in ('AXDialog', 'AXSystemDialog'):
                        containers.append(element)
                        continue
                    nested = copy(element, 'AXSheets')
                    children = copy(element, 'AXChildren') if depth < 5 and role not in ('AXScrollArea', 'AXOutline') else None
                    for collection, direct in ((nested, True), (children, False)):
                        if collection:
                            try:
                                if core.CFGetTypeID(collection) == core.CFArrayGetTypeID():
                                    for index in range(min(core.CFArrayGetCount(collection), 40)):
                                        item = core.CFRetain(core.CFArrayGetValueAtIndex(collection, index))
                                        retained.append(item)
                                        (containers if direct else pending).append(item if direct else (item, depth + 1))
                            finally:
                                core.CFRelease(collection)
                container_ids = set()
                for container in containers:
                    identity = core.CFHash(container)
                    if identity in container_ids:
                        continue
                    container_ids.add(identity)
                    fields, buttons, output = [], [], []
                    origin, account_matches = False, True
                    scan = [(container, 0)]
                    seen = set()
                    while scan and len(seen) < 120:
                        element, depth = scan.pop(0)
                        identity = core.CFHash(element)
                        if identity in seen:
                            continue
                        seen.add(identity)
                        role = text(element, 'AXRole')
                        if is_secure(element):
                            fields.append(element)
                            output.insert(0, {'role': role, 'label': 'AXSecureTextField', 'value': ''})
                            continue
                        if role == 'AXTextField':
                            account = text(element, 'AXValue').strip()
                            account_matches = account_matches and (not account or account in
                                ('admin', pwd.getpwnam('admin').pw_gecos))
                        if role in ('AXStaticText', 'AXWindow', 'AXSheet'):
                            for attribute in ('AXTitle', 'AXDescription', 'AXValue'):
                                phrase = text(element, attribute)
                                if phrase in origins:
                                    origin = True
                                    output.append({'role': role, 'label': phrase, 'value': ''})
                        if role == 'AXButton':
                            labels = [text(element, attribute) for attribute in ('AXTitle', 'AXDescription', 'AXValue')]
                            known = {'ok', 'cancel', 'unlock', 'allow', 'modify settings', 'use password', 'enter password'}
                            title = next((value for value in labels if normalized(value) in known),
                                         next((value for value in labels if value), ''))
                            actions = action_names(element)
                            if normalized(title) in {'ok', 'unlock', 'allow', 'modify settings'} and 'AXPress' in actions:
                                buttons.append(element)
                            # Unknown public button labels/actions stay visible
                            # in bounded diagnostics; never infer their action.
                            output.append({'role': role, 'label': title, 'value': ','.join(actions)[:80]})
                        children = copy(element, 'AXChildren') if depth < 10 else None
                        if children:
                            try:
                                if core.CFGetTypeID(children) == core.CFArrayGetTypeID():
                                    for index in range(min(core.CFArrayGetCount(children), 40)):
                                        item = core.CFRetain(core.CFArrayGetValueAtIndex(children, index))
                                        retained.append(item)
                                        scan.append((item, depth + 1))
                            finally:
                                core.CFRelease(children)
                    if fields:
                        if origin and not account_matches:
                            PHASE = 'ax-auth-account-mismatch'
                            POLICY_LAYOUT = output[:8]
                            raise RuntimeError('Original authentication account required')
                        if origin and account_matches and len(fields) == 1 and len(buttons) == 1 and not auth_submitted:
                            # The original credential stays on this guest; no
                            # host transport, command line, new file or log.
                            auth_submitted = True
                            with verified_customer_password(core, expected) as secret:
                                PHASE = 'ax-auth-submit'
                                if ax.AXUIElementSetAttributeValue(fields[0], attributes['AXValue'], secret):
                                    PHASE = 'ax-action-uncertain'
                                    raise RuntimeError('Native authentication field outcome uncertain')
                                perform(buttons[0], 'AXPress')
                            for _ in range(8):
                                if policy_ready():
                                    return []
                                time.sleep(0.15)
                            return []  # Reinspect the actual sheet; never retype.
                        return output[:8]
            finally:
                for element in retained:
                    core.CFRelease(element)
                if target:
                    core.CFRelease(target)
        return []

    def choose_policy(record, wanted):
        global PHASE
        PHASE = 'ax-select'
        # A displayed value is not a write receipt. Always invoke the exact
        # desired menu item once, including when it is already displayed.
        option = menu_choice(record['element'], wanted)
        if option is None:
            actions = action_names(record['element'])
            perform(record['element'], 'AXShowMenu' if 'AXShowMenu' in actions else 'AXPress')
            for _ in range(10):
                option = menu_choice(record['element'], wanted)
                if option:
                    break
                time.sleep(0.1)
        if option is None:
            PHASE = 'ax-action-uncertain'
            raise RuntimeError('Native policy menu not observed')
        try:
            perform(option, 'AXPress')
        finally:
            core.CFRelease(option)

    def settled_policy():
        for _ in range(8):
            if policy_ready():
                return True, []
            authentication = authentication_controls()
            if authentication:
                return False, authentication
            time.sleep(0.15)
        return False, []

    def choose_identified_developers(record):
        authentication = authentication_controls()
        if authentication:
            return authentication
        choose_policy(record, desired)
        ready, authentication = settled_policy()
        if ready or authentication:
            return authentication
        if not any(normalized(text(record['element'], field)) in desired
                   for field in ('AXTitle', 'AXDescription', 'AXValue')):
            raise RuntimeError('Native policy selector did not settle')
        # Reconcile this measured vendor inconsistency through one stricter
        # standard choice, then the desired one. Never select Anywhere or
        # disable assessment; do not repeat this semantic transition.
        choose_policy(record, {'app store'})
        time.sleep(0.2)
        authentication = authentication_controls()
        if authentication:
            return authentication
        if not any(normalized(text(record['element'], field)) == 'app store'
                   for field in ('AXTitle', 'AXDescription', 'AXValue')):
            raise RuntimeError('Stricter native policy selection not observed')
        choose_policy(record, desired)
        _, authentication = settled_policy()
        return authentication

    phrases = ('allow apps', 'allow applications', 'app store', 'identified developer', 'known developer', 'privacy & security')
    controls, needs_auth, queue, held = [], False, [], []
    selected, scroll_rounds = False, 0
    application = ax.AXUIElementCreateApplication(pid)
    if not application:
        raise RuntimeError('Customer Settings AX unavailable')
    ax.AXUIElementSetMessagingTimeout(application, 1.0)
    diagnostic_deadline = time.monotonic() + 20
    pane_ready = False
    try:
        # PID availability does not mean this SwiftUI pane has painted. Start
        # only from windows, excluding the application's global menu entirely.
        while time.monotonic() < diagnostic_deadline:
            for element in held:
                core.CFRelease(element)
            held.clear()
            records = []
            windows = copy(application, 'AXWindows')
            controls, needs_auth, seen = [], False, set()
            if windows:
                try:
                    if core.CFGetTypeID(windows) == core.CFArrayGetTypeID():
                        for index in range(min(core.CFArrayGetCount(windows), 4)):
                            queue.append((core.CFRetain(core.CFArrayGetValueAtIndex(windows, index)), 0, 'window[' + str(index) + ']'))
                finally:
                    core.CFRelease(windows)
            while queue and len(seen) < 400 and time.monotonic() < diagnostic_deadline:
                element, depth, ancestry = queue.pop(0)
                try:
                    identity = core.CFHash(element)
                    if identity in seen:
                        continue
                    seen.add(identity)
                    role = text(element, 'AXRole')
                    needs_auth = needs_auth or is_secure(element)
                    if is_secure(element) or role in ('AXMenuBar', 'AXMenuBarItem'):
                        continue
                    title, description, value = (text(element, name) for name in ('AXTitle', 'AXDescription', 'AXValue'))
                    if ancestry == content_path or ancestry.startswith(content_path + '/'):
                        retained = core.CFRetain(element)
                        held.append(retained)
                        records.append({'element': retained, 'path': ancestry, 'role': role,
                                        'title': title, 'description': description, 'value': value})
                    label = next((v for v in (title, description) if any(p in v.lower() for p in phrases)), '')
                    value = value if any(p in value.lower() for p in phrases) else ''
                    pane_ready = pane_ready or (role in ('AXWindow', 'AXStaticText') and
                        any('privacy & security' in v.lower() for v in (label, value)))
                    if role in ('AXScrollArea', 'AXScrollBar'):
                        # Export only native action names and role/index ancestry,
                        # never sidebar items or account/profile text.
                        identifier = text(element, 'AXIdentifier')
                        public_identifier = identifier if identifier.startswith(('com.apple.settings.', 'PrivacySecurity')) else ''
                        label = (public_identifier + ' ' + ancestry).strip()[-120:]
                        orientation = text(element, 'AXOrientation')
                        orientation = orientation if orientation in ('AXVerticalOrientation', 'AXHorizontalOrientation') else ''
                        value = (scroll_actions(element) + ' ' + orientation).strip()[:120]
                    row = {'role': role, 'label': label, 'value': value}
                    if (role in ('AXWindow', 'AXPopUpButton', 'AXRadioButton', 'AXStaticText', 'AXButton', 'AXCheckBox', 'AXScrollArea', 'AXScrollBar') and
                            (label or value) and row not in controls and len(controls) < 8):
                        controls.append(row)
                    children = copy(element, 'AXChildren') if depth < 18 else None
                    if children:
                        try:
                            if core.CFGetTypeID(children) == core.CFArrayGetTypeID():
                                for index in range(min(core.CFArrayGetCount(children), 100)):
                                    if len(queue) < 400:
                                        queue.append((core.CFRetain(core.CFArrayGetValueAtIndex(children, index)), depth + 1, ancestry + '/' + role + '[' + str(index) + ']'))
                        finally:
                            core.CFRelease(children)
                finally:
                    core.CFRelease(element)
            for element, _, _ in queue:
                core.CFRelease(element)
            queue.clear()
            if needs_auth:
                authentication = authentication_controls()
                if authentication:
                    controls = authentication
                    break
                needs_auth = False
                if policy_ready():
                    selected = True
                    break
                time.sleep(0.2)
                continue
            if selected:
                break
            labels = [record for record in records if any(normalized(record[field]) == 'allow applications from'
                      for field in ('title', 'description', 'value'))]
            candidates = []
            for record in records:
                if not any(normalized(record[field]) in choices for field in ('title', 'description', 'value')):
                    continue
                if not any(action in action_names(record['element']) for action in ('AXPress', 'AXShowMenu')):
                    continue
                if any(record['path'].startswith(label['path'].rsplit('/', level)[0] + '/')
                       for label in labels for level in (1, 2)):
                    candidates.append(record)
            candidates = [record for record in candidates if not any(
                other['path'].startswith(record['path'] + '/') for other in candidates if other is not record)]
            if pane_ready and len(candidates) == 1:
                authentication = choose_identified_developers(candidates[0])
                selected = True
                if authentication:
                    controls, needs_auth = authentication, True
                    break
                time.sleep(0.3)
                continue  # Inspect actual authentication state after the action.
            # Associated rows may use AXMenuButton/AXComboBox or other native
            # roles. Export those exact adjacent public controls, not a guessed
            # role allowlist or the application's menus.
            adjacent = [record for record in records if any(
                record['path'].startswith(label['path'].rsplit('/', 1)[0] + '/') for label in labels)]
            for record in adjacent:
                if record['role'] in ('AXGroup', 'AXStaticText'):
                    continue
                row = {'role': record['role'], 'label': record['title'] or record['description'],
                       'value': (record['value'] + ' ' + scroll_actions(record['element'])).strip()[:120]}
                if row not in controls:
                    controls.insert(0, row)
                    controls = controls[:8]
            scrollers = [record for record in records if record['path'] == content_path and record['role'] == 'AXScrollArea'
                         and 'AXScrollDownByPage' in action_names(record['element'])]
            if pane_ready and len(scrollers) == 1 and scroll_rounds < 4:
                PHASE = 'ax-scroll'
                perform(scrollers[0]['element'], 'AXScrollDownByPage')
                scroll_rounds += 1
            time.sleep(0.5)
        if selected and policy_ready() and not settings_preexisting:
            # Close only the policy window created by this bootstrap. A Settings
            # process that already existed belongs to the user and is preserved.
            verify_ui_process(pid, app + '/Contents/MacOS/System Settings')
            windows = copy(application, 'AXWindows')
            if windows:
                try:
                    if core.CFGetTypeID(windows) == core.CFArrayGetTypeID() and core.CFArrayGetCount(windows) == 1:
                        window = core.CFArrayGetValueAtIndex(windows, 0)
                        if normalized(text(window, 'AXTitle')) == 'privacy and security':
                            sheets = copy(window, 'AXSheets')
                            try:
                                no_sheet = not sheets or (core.CFGetTypeID(sheets) == core.CFArrayGetTypeID() and
                                                         core.CFArrayGetCount(sheets) == 0)
                                close_button = copy(window, 'AXCloseButton') if no_sheet else None
                                if close_button:
                                    try:
                                        if text(close_button, 'AXRole') == 'AXButton' and 'AXPress' in action_names(close_button):
                                            perform(close_button, 'AXPress')
                                    finally:
                                        core.CFRelease(close_button)
                            finally:
                                if sheets:
                                    core.CFRelease(sheets)
                finally:
                    core.CFRelease(windows)
    finally:
        core.CFRelease(application)
        for element in held:
            core.CFRelease(element)
        for element, _, _ in queue:
            core.CFRelease(element)
        for attribute in attributes.values():
            core.CFRelease(attribute)
    if not valid_policy_layout(controls):
        raise RuntimeError('Closed customer policy layout required')
    return controls, needs_auth, pane_ready, selected


def prepare_locked_setup_login(core, expected):
    """Restore existing authenticated first-setup auto-login; never change a password."""
    observed = subprocess.check_output(['/usr/sbin/ioreg', '-a', '-n', 'Root', '-d', '1'], timeout=5)
    if len(observed) > 262144:
        raise RuntimeError('Bounded customer console observation required')
    rows = plistlib.loads(observed)
    rows = [rows] if isinstance(rows, dict) else rows
    sessions = [session for row in rows for session in row.get('IOConsoleUsers', [])
                if session.get('kCGSSessionUserIDKey') == os.stat('/dev/console').st_uid and session.get('kCGSessionLoginDoneKey') is True]
    if len(sessions) != 1 or sessions[0].get('kCGSSessionUserIDKey') != 501 or sessions[0].get('kCGSSessionUserNameKey') != 'admin':
        raise RuntimeError('Original customer GUI account required')
    if sessions[0].get('CGSSessionScreenIsLocked') is not True:
        return False
    before_owner = customer_owner(expected)
    prefs = Path('/Library/Preferences/com.apple.loginwindow.plist')
    info = prefs.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or
            info.st_mode & 0o022 or info.st_size > 16384 or prefs.resolve() != prefs):
        raise RuntimeError('Original automatic login preferences required')
    original = plistlib.loads(prefs.read_bytes())
    if original.get('autoLoginUser') != 'admin':
        raise RuntimeError('Original automatic login required')
    # Verify the current account AND login keychain using the retained native
    # auto-login credential in memory. No unlock keystrokes, password changes,
    # screen-lock policy changes or security exceptions are performed.
    with verified_customer_password(core, expected):
        subprocess.run(['/usr/bin/defaults', 'write', '/Library/Preferences/com.apple.loginwindow',
                        'autoLoginUserScreenLocked', '-bool', 'false'], check=True, timeout=5)
        wanted = dict(original, autoLoginUserScreenLocked=False)
        if plistlib.loads(prefs.read_bytes()) != wanted or customer_owner(expected) != before_owner:
            raise RuntimeError('Original automatic login changed')
    return True


def restore_identified_developers(expected, native_baseline=None, cli_transport_sha256=None):
    global PHASE, POLICY_LAYOUT
    PHASE = 'ax-context'
    source = Path(__file__).with_name('managed-permissions.py')
    specification = importlib.util.spec_from_file_location('customer_managed_permissions', source)
    permissions = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(permissions)
    if native_baseline is not None:
        PHASE = 'ax-runtime'
        permissions.customer_packaged_launcher(native_baseline)
    PHASE = 'native-read'
    security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
    core = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    core.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
    core.CFStringCreateWithCString.restype = ctypes.c_void_p
    core.CFBooleanGetValue.argtypes = [ctypes.c_void_p]
    core.CFBooleanGetValue.restype = ctypes.c_bool
    core.CFRelease.argtypes = [ctypes.c_void_p]
    core.CFErrorGetCode.argtypes = [ctypes.c_void_p]
    core.CFErrorGetCode.restype = ctypes.c_long
    security.SecAssessmentControl.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    security.SecAssessmentControl.restype = ctypes.c_bool

    def control(name, readback=False):
        global NATIVE_ERROR_CODE
        operation = core.CFStringCreateWithCString(None, name.encode('ascii'), 0x08000100)
        if not operation:
            raise RuntimeError('Native policy control unavailable')
        result, error = ctypes.c_void_p(), ctypes.c_void_p()
        try:
            ok = security.SecAssessmentControl(operation, ctypes.byref(result) if readback else None, ctypes.byref(error))
            if error.value:
                NATIVE_ERROR_CODE = core.CFErrorGetCode(error)
            if not ok or error.value or (readback and not result.value):
                raise RuntimeError('Native policy control failed')
            return core.CFBooleanGetValue(result) if readback else True
        finally:
            core.CFRelease(operation)
            if error.value:
                core.CFRelease(error)

    # Never enable identified developers while the assessment engine is off.
    if not control('ui-status', True):
        raise RuntimeError('Gatekeeper assessments must remain enabled')
    changed = not (control('ui-get-devid', True) and control('ui-get-notarized', True))
    # Packaged and CLI-artifact guests share the reviewed locked-login recovery
    # so the Accessibility policy step never targets a locked desktop.
    if (native_baseline is not None or cli_transport_sha256 is not None) and prepare_locked_setup_login(core, expected):
        return {'kind': 'aglit-customer-vendor-policy-resume-v1', 'state': 'restart-required'}
    if changed:
        PHASE = 'ax-context'
        lifecycle = None
        def mark_phase(value):
            global PHASE
            PHASE = value
        try:
            with permissions.customer_vendor_policy_accessibility(lambda: customer_owner(expected), mark_phase, native_baseline, cli_transport_sha256) as lifecycle:
                PHASE = 'ax-layout'
                POLICY_LAYOUT, needs_auth, pane_ready, selected = inspect_standard_policy_controls(core, lambda: all(control(name, True) for name in ('ui-status', 'ui-get-devid', 'ui-get-notarized')), expected)
                PHASE = 'ax-needs-auth' if needs_auth else 'ax-layout' if pane_ready else 'ax-pane-pending'
        finally:
            if lifecycle is not None and not lifecycle['restored']:
                PHASE = 'ax-restore'
        if not selected:
            raise RuntimeError('Observed customer policy layout requires review')
        # The native policy getters, and then the unchanged vendor assessment,
        # own success. A clicked menu item alone never completes bootstrap.
        if not all(control(name, True) for name in ('ui-status', 'ui-get-devid', 'ui-get-notarized')):
            PHASE = 'ax-needs-auth' if needs_auth else 'ax-selection-pending'
            raise RuntimeError('Native policy selection not accepted')
    PHASE = 'readback'
    if not all(control(name, True) for name in ('ui-status', 'ui-get-devid', 'ui-get-notarized')):
        raise RuntimeError('Native policy readback failed')
    return {'kind': 'aglit-customer-vendor-policy-v1', 'assessmentsEnabled': True,
            'identifiedDevelopersEnabled': True, 'notarizedDevelopersEnabled': True, 'changed': changed}


def main():
    global PHASE, NATIVE_ERROR_CODE, POLICY_LAYOUT
    request = sys.stdin.buffer.read(4097)
    expected = json.loads(request)
    baseline_supplied = isinstance(expected, dict) and 'nativeBaseline' in expected
    native_baseline = expected.pop('nativeBaseline') if baseline_supplied else None
    if baseline_supplied and not isinstance(native_baseline, dict):
        raise RuntimeError('Closed packaged guest baseline required')
    # CLI-artifact guests name their digest-pinned Host transport Node as the
    # Accessibility launcher; never together with a packaged baseline.
    transport_supplied = isinstance(expected, dict) and 'cliTransportSha256' in expected
    cli_transport_sha256 = expected.pop('cliTransportSha256') if transport_supplied else None
    if transport_supplied and (baseline_supplied or not isinstance(cli_transport_sha256, str) or
                               not re.fullmatch(r'[a-f0-9]{64}', cli_transport_sha256)):
        raise RuntimeError('Closed CLI transport launcher required')
    if (len(request) > 4096 or not isinstance(expected, dict) or
            set(expected) != {'kind', 'installationId', 'hostBinding', 'vmId', 'enrollmentRevision'} or
            any(not isinstance(value, str) or not 0 < len(value) <= 256 for value in expected.values())):
        raise RuntimeError('Exact customer enrollment required')
    PHASE = 'enrollment'
    before = customer_owner(expected)
    if sys.argv[1:] == ['--root'] and os.getuid() == os.geteuid() == 0:
        result = restore_identified_developers(expected, native_baseline, cli_transport_sha256)
        if customer_owner(expected) != before:
            raise RuntimeError('Customer enrollment changed')
        print(json.dumps(result))
    elif not sys.argv[1:] and os.getuid() == os.geteuid() == 501:
        PHASE = 'sudo'
        completed = subprocess.run(['/usr/bin/sudo', '-n', '/bin/launchctl', 'asuser', '501', '/usr/bin/python3', '-I', str(Path(__file__).resolve()), '--root'],
                                   input=request, capture_output=True)
        if completed.returncode:
            # Forward only the child's closed stage; native errors and owner
            # data never leave this helper through diagnostics.
            for line in completed.stderr[:4096].splitlines():
                try:
                    failure = json.loads(line)
                    if (set(failure) == {'kind', 'phase', 'nativeErrorCode', 'controls'} and
                            failure['kind'] == 'aglit-customer-vendor-policy-failed-v1' and
                            failure['phase'] in PHASES and
                            (failure['nativeErrorCode'] is None or
                             type(failure['nativeErrorCode']) is int and abs(failure['nativeErrorCode']) < 2 ** 53) and
                            valid_policy_layout(failure['controls'])):
                        PHASE = failure['phase']
                        NATIVE_ERROR_CODE = failure['nativeErrorCode']
                        POLICY_LAYOUT = failure['controls']
                except (ValueError, TypeError):
                    pass
            raise RuntimeError('Native policy bootstrap failed')
        PHASE = 'enrollment'
        if customer_owner(expected) != before:
            raise RuntimeError('Customer enrollment changed')
        sys.stdout.buffer.write(completed.stdout)
    else:
        raise RuntimeError('Original customer bootstrap required')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print(json.dumps({'kind': 'aglit-customer-vendor-policy-failed-v1', 'phase': PHASE,
                          'nativeErrorCode': NATIVE_ERROR_CODE, 'controls': POLICY_LAYOUT}), file=sys.stderr)
        sys.exit(1)
