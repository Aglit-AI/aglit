"""Windows custody primitives for the shared installed-employee migration.

No identity is allocated here and no ownership document is interpreted or migrated.
The shared helper owns its unchanged plan, allowlists, journal and SQL transactions.
"""
import base64
import contextlib
import ctypes
from ctypes import wintypes as W
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import secrets

if sys.platform != "win32":
    raise RuntimeError("Windows custody adapter requires Windows")

K = ctypes.WinDLL("kernel32", use_last_error=True)
A = ctypes.WinDLL("advapi32", use_last_error=True)
INVALID = ctypes.c_void_p(-1).value
TRUSTED = {"S-1-5-18", "S-1-5-32-544"}
REPARSE = 0x400
UNTRUSTED_WRITE = 0x10000000 | 0x40000000 | 0x000D0156
SID_PATTERN = re.compile(r"^S-1-(?:\d+-)*\d+$")
K.GetCurrentProcess.restype = W.HANDLE
K.CloseHandle.argtypes = [W.HANDLE]
K.LocalFree.argtypes = [W.HLOCAL]
K.LocalFree.restype = W.HLOCAL
A.OpenProcessToken.argtypes = [W.HANDLE, W.DWORD, ctypes.POINTER(W.HANDLE)]
A.GetTokenInformation.argtypes = [W.HANDLE, ctypes.c_int, W.LPVOID, W.DWORD, ctypes.POINTER(W.DWORD)]
A.ConvertSidToStringSidW.argtypes = [W.LPVOID, ctypes.POINTER(W.LPWSTR)]
A.GetNamedSecurityInfoW.argtypes = [W.LPWSTR, ctypes.c_int, W.DWORD,
    ctypes.POINTER(W.LPVOID), ctypes.POINTER(W.LPVOID), ctypes.POINTER(W.LPVOID),
    ctypes.POINTER(W.LPVOID), ctypes.POINTER(W.LPVOID)]
A.GetNamedSecurityInfoW.restype = W.DWORD
A.GetAclInformation.argtypes = [W.LPVOID, W.LPVOID, W.DWORD, ctypes.c_int]
A.GetAce.argtypes = [W.LPVOID, W.DWORD, ctypes.POINTER(W.LPVOID)]
A.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
    W.LPCWSTR, W.DWORD, ctypes.POINTER(W.LPVOID), ctypes.POINTER(W.DWORD)]
K.CreateFileW.argtypes = [W.LPCWSTR, W.DWORD, W.DWORD, W.LPVOID, W.DWORD, W.DWORD, W.HANDLE]
K.CreateFileW.restype = W.HANDLE
K.FlushFileBuffers.argtypes = [W.HANDLE]
K.WriteFile.argtypes = [W.HANDLE, W.LPVOID, W.DWORD, ctypes.POINTER(W.DWORD), W.LPVOID]
K.MoveFileExW.argtypes = [W.LPCWSTR, W.LPCWSTR, W.DWORD]

class AclSize(ctypes.Structure):
    _fields_ = [("AceCount", W.DWORD), ("AclBytesInUse", W.DWORD), ("AclBytesFree", W.DWORD)]

class SecurityAttributes(ctypes.Structure):
    _fields_ = [("nLength", W.DWORD), ("lpSecurityDescriptor", W.LPVOID), ("bInheritHandle", W.BOOL)]

def wincheck(ok, message):
    if not ok:
        raise OSError(ctypes.get_last_error(), message)

def sid_text(pointer):
    value = W.LPWSTR()
    wincheck(A.ConvertSidToStringSidW(pointer, ctypes.byref(value)), "Cannot verify Windows SID")
    try:
        result = value.value
        if not SID_PATTERN.fullmatch(result):
            raise ValueError("Unexpected Windows SID")
        return result
    finally:
        K.LocalFree(ctypes.cast(value, W.HLOCAL))

def current_sid():
    token, required = W.HANDLE(), W.DWORD()
    wincheck(A.OpenProcessToken(K.GetCurrentProcess(), 8, ctypes.byref(token)), "Cannot verify current token")
    try:
        A.GetTokenInformation(token, 1, None, 0, ctypes.byref(required))
        value = ctypes.create_string_buffer(required.value)
        wincheck(A.GetTokenInformation(token, 1, value, required, ctypes.byref(required)), "Cannot read current token SID")
        return sid_text(ctypes.c_void_p.from_buffer(value).value)
    finally:
        K.CloseHandle(token)

def acl_check(path, private=False, exact_owner=True):
    owner, dacl, descriptor = W.LPVOID(), W.LPVOID(), W.LPVOID()
    error = A.GetNamedSecurityInfoW(str(path), 1, 5, ctypes.byref(owner), None,
        ctypes.byref(dacl), None, ctypes.byref(descriptor))
    if error:
        raise OSError(error, "Cannot verify original Windows file security")
    try:
        user = current_sid()
        owner_id = sid_text(owner)
        allowed = TRUSTED | {user}
        if owner_id != user and (exact_owner or owner_id not in allowed):
            raise ValueError("Original Windows file owner SID differs: " + path.name)
        if not dacl.value:
            raise ValueError("Original Windows file must have an explicit non-null DACL")
        info = AclSize()
        wincheck(A.GetAclInformation(dacl, ctypes.byref(info), ctypes.sizeof(info), 2), "Cannot inspect original DACL")
        for index in range(info.AceCount):
            ace = W.LPVOID()
            wincheck(A.GetAce(dacl, index, ctypes.byref(ace)), "Cannot inspect original ACE")
            header = ctypes.string_at(ace, 4)
            ace_type, flags = header[0], header[1]
            if flags & 8 or ace_type == 1:  # Inherit-only and deny ACEs cannot grant current-object access.
                continue
            if ace_type != 0:
                raise ValueError("Unsupported access-grant ACE; original custody cannot be established")
            mask = ctypes.c_uint32.from_address(ace.value + 4).value
            principal = sid_text(ace.value + 8)
            if principal not in allowed and (mask & (0xFFEFFFFF if private else UNTRUSTED_WRITE)):
                raise ValueError("Untrusted Windows file access is granted: " + path.name)
        return owner_id
    finally:
        K.LocalFree(descriptor)

def canonical(path):
    path = Path(path)
    if not path.is_absolute() or not re.fullmatch(r"[A-Za-z]:", path.drive):
        raise ValueError("Absolute local Windows path required")
    # lstat inspects each component without resolving away junctions or symlinks.
    for part in reversed((path, *path.parents)):
        info = part.lstat()
        if getattr(info, "st_file_attributes", 0) & REPARSE:
            raise ValueError("Original Windows path contains a reparse point")
    if os.path.normcase(str(path.resolve(strict=True))) != os.path.normcase(str(path)):
        raise ValueError("Canonical original Windows path required")
    return path

def original_file(file, private=False, max_bytes=8 * 1024 * 1024):
    file = canonical(file)
    info = file.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > max_bytes:
        raise ValueError("Bounded original single-link regular Windows file required: " + file.name)
    acl_check(file, private=private)
    return info

def original_profile(profile):
    canonical(profile)
    if profile.name != "profile" or not profile.is_dir():
        raise ValueError("Canonical original Windows native profile required")
    acl_check(profile, private=True)
    acl_check(canonical(profile.parent), private=True)

def source_directory(source):
    canonical(source)
    if not source.is_dir():
        raise ValueError("Original Windows source directory required")
    acl_check(source, private=False)

def executable_hash(executable):
    executable = canonical(executable)
    before = executable.stat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > 512 * 1024 * 1024:
        raise ValueError("Original single-link native Windows executable required")
    # Admin/SYSTEM ownership is normal for an installed native executable, unlike profile state.
    acl_check(executable, private=False, exact_owner=False)
    value = hashlib.sha256()
    with executable.open("rb") as binary:
        for chunk in iter(lambda: binary.read(1024 * 1024), b""):
            value.update(chunk)
    after = executable.stat()
    if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != \
            (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
        raise ValueError("Original Windows native executable changed")
    return value.hexdigest()

def transferred_provenance(args, profile, receipt):
    pins = (args.expected_source_root, args.expected_receipt_sha256, args.expected_executable_sha256)
    if not all(pins) or not all(re.fullmatch(r"[a-f0-9]{64}", p) for p in pins[1:]):
        raise ValueError("Windows adoption requires exact original source, receipt and executable pins")
    source = Path(pins[0])
    source_directory(source)
    file = profile.parent / "installation.json"
    original_file(file, private=True)
    raw = file.read_bytes()
    if hashlib.sha256(raw).hexdigest() != pins[1] or json.loads(raw) != receipt:
        raise ValueError("Original Windows installation receipt changed")
    if receipt.get("kind") != "aglit-computer-use-development-v1" or \
            receipt.get("root") != str(profile.parent) or receipt.get("profile") != str(profile) or \
            receipt.get("sourceRoot") != str(source) or receipt.get("sha256") != pins[2]:
        raise ValueError("Original Windows installation provenance differs")
    executable = Path(receipt["executable"])
    if executable_hash(executable) != pins[2]:
        raise ValueError("Original Windows executable digest differs")
    return {"sourceRoot": str(source), "receiptSha256": pins[1], "executable": str(executable),
        "canonicalExecutable": str(executable.resolve(strict=True)), "executableSha256": pins[2],
        "platform": "win32", "profileOwnerSid": current_sid()}

def rsa_public_identity(profile, receipt):
    original_file(profile / "app-rsa-key.pem", private=True)
    executable = Path(receipt["executable"])
    if executable_hash(executable) != receipt["sha256"]:
        raise ValueError("Original RSA reader executable changed")
    # The exact receipt-pinned original Electron runs only its Node crypto entry.
    # Neither private PEM bytes nor public DER bytes are printed by this helper.
    script = """const fs=require('node:fs'),crypto=require('node:crypto');
const key=crypto.createPrivateKey(fs.readFileSync(process.argv[1]));
if(key.asymmetricKeyType!=='rsa')throw Error('Original RSA key required');
const pub=crypto.createPublicKey(key),bits=pub.asymmetricKeyDetails?.modulusLength;
console.log(JSON.stringify({der:pub.export({type:'spki',format:'der'}).toString('base64'),bits}));"""
    env = dict(os.environ, ELECTRON_RUN_AS_NODE="1")
    result = subprocess.run([str(executable), "-e", script, str(profile / "app-rsa-key.pem")],
        env=env, capture_output=True, check=True, timeout=15)
    data = json.loads(result.stdout)
    if not isinstance(data.get("bits"), int) or data["bits"] < 2048:
        raise ValueError("Original RSA device identity must be at least 2048 bits")
    der = base64.b64decode(data["der"], validate=True)
    if not 256 <= len(der) <= 16384:
        raise ValueError("Bounded original RSA public identity required")
    return der, ("Public-Key: (" + str(data["bits"]) + " bit)").encode()

def powershell_json(script):
    executable = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    command = base64.b64encode(script.encode("utf-16-le")).decode()
    result = subprocess.run([str(executable), "-NoProfile", "-NonInteractive", "-EncodedCommand", command],
        capture_output=True, check=True, timeout=20)
    return json.loads(result.stdout.decode("utf-8-sig"))

class RmUniqueProcess(ctypes.Structure):
    _fields_ = [("pid", W.DWORD), ("started", W.FILETIME)]

class RmProcessInfo(ctypes.Structure):
    _fields_ = [("process", RmUniqueProcess), ("application", W.WCHAR * 256),
        ("service", W.WCHAR * 64), ("applicationType", W.DWORD), ("status", W.DWORD),
        ("sessionId", W.DWORD), ("restartable", W.BOOL)]

def database_holders(file):
    # Read-only OS resource inventory. Do not stop/restart applications with Restart Manager.
    manager = ctypes.WinDLL("rstrtmgr", use_last_error=True)
    manager.RmStartSession.argtypes = [ctypes.POINTER(W.DWORD), W.DWORD, W.LPWSTR]
    manager.RmRegisterResources.argtypes = [W.DWORD, W.UINT, ctypes.POINTER(W.LPCWSTR),
        W.UINT, W.LPVOID, W.UINT, W.LPVOID]
    manager.RmGetList.argtypes = [W.DWORD, ctypes.POINTER(W.UINT), ctypes.POINTER(W.UINT),
        ctypes.POINTER(RmProcessInfo), ctypes.POINTER(W.DWORD)]
    manager.RmEndSession.argtypes = [W.DWORD]
    session, key = W.DWORD(), ctypes.create_unicode_buffer(33)
    if manager.RmStartSession(ctypes.byref(session), 0, key):
        raise ValueError("Cannot verify original Windows database holder inventory")
    try:
        names = (W.LPCWSTR * 1)(str(file))
        if manager.RmRegisterResources(session, 1, names, 0, None, 0, None):
            raise ValueError("Cannot register original Windows database holder inventory")
        needed, count, reasons = W.UINT(), W.UINT(), W.DWORD()
        result = manager.RmGetList(session, ctypes.byref(needed), ctypes.byref(count), None, ctypes.byref(reasons))
        if result == 0 and needed.value == 0:
            return set()
        if result != 234 or not 0 < needed.value <= 256:
            raise ValueError("Original Windows database holder inventory is incomplete")
        entries = (RmProcessInfo * needed.value)()
        count.value = needed.value
        if manager.RmGetList(session, ctypes.byref(needed), ctypes.byref(count), entries, ctypes.byref(reasons)):
            raise ValueError("Original Windows database holder inventory changed")
        return {entries[i].process.pid for i in range(count.value)}
    finally:
        manager.RmEndSession(session)

def stopped(profile, receipt, databases):
    script = """$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
@(Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath,CommandLine) | ConvertTo-Json -Compress"""
    rows = powershell_json(script)
    if not isinstance(rows, list):
        raise ValueError("Original Windows process inventory is incomplete")
    executable = os.path.normcase(str(canonical(Path(receipt["executable"]))))
    markers = [str(profile).lower(), str(profile.parent / "source-app").lower()]
    for row in rows:
        if row.get("ProcessId") == os.getpid():
            continue
        binary = row.get("ExecutablePath")
        command = row.get("CommandLine")
        if str(row.get("Name", "")).lower() == Path(receipt["executable"]).name.lower() and not binary:
            raise ValueError("Original Windows native process executable is inaccessible")
        if isinstance(binary, str) and os.path.normcase(binary) == executable or \
                isinstance(command, str) and any(marker in command.lower() for marker in markers):
            raise ValueError("Stop the original Windows native profile before applying the UUID migration")
        if binary is None and isinstance(command, str) and Path(receipt["executable"]).name.lower() in command.lower():
            raise ValueError("Original native Windows process ownership could not be verified")
    # Share-denied probes include SQLite sidecars. They are closed before SQLite
    # opens its own transaction; the original stopped-runtime checks are repeated under our OS lock.
    for database in databases:
        for file in (database, Path(str(database) + "-wal"), Path(str(database) + "-shm")):
            if not file.exists():
                continue
            original_file(file)
            handle = K.CreateFileW(str(file), 0xC0000000, 0, None, 3, 0x00200000, None)
            if handle == INVALID:
                holders = database_holders(file)
                # Match the Mac lsof guard: the helper's own SQLite connection is allowed,
                # but absence of authoritative evidence, or any other holder, refuses.
                if holders != {os.getpid()}:
                    raise ValueError("Original Windows profile database is still open or inaccessible: " + file.name)
            else:
                K.CloseHandle(handle)

@contextlib.contextmanager
def private_create(file, disposition):
    descriptor, length = W.LPVOID(), W.DWORD()
    sid = current_sid()
    sddl = "O:" + sid + "D:P(A;;FA;;;" + sid + ")(A;;FA;;;SY)"
    wincheck(A.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, ctypes.byref(descriptor),
        ctypes.byref(length)), "Cannot establish Windows private file security")
    try:
        attrs = SecurityAttributes(ctypes.sizeof(SecurityAttributes), descriptor, False)
        handle = K.CreateFileW(str(file), 0xC0000000, 0, ctypes.byref(attrs), disposition,
            0x80200000, None)
        if handle == INVALID:
            raise OSError(ctypes.get_last_error(), "Cannot exclusively open private original Windows file")
        try:
            yield handle
        finally:
            K.CloseHandle(handle)
    finally:
        K.LocalFree(descriptor)

def durable_bytes(file, data, exclusive=False, mode=0o600):
    canonical(file.parent)
    acl_check(file.parent, private=True)
    if file.exists():
        original_file(file, private=(mode & 0o077) == 0)
    temporary = file.parent / (file.name + ".employee-identity-next-" + secrets.token_hex(16))
    try:
        with private_create(temporary, 1) as handle:
            count = W.DWORD()
            payload = ctypes.create_string_buffer(data)
            wincheck(K.WriteFile(handle, payload, len(data), ctypes.byref(count), None) and
                count.value == len(data), "Cannot write complete private Windows migration evidence")
            wincheck(K.FlushFileBuffers(handle), "Cannot flush private Windows migration evidence")
        wincheck(K.MoveFileExW(str(temporary), str(file), 8 | (0 if exclusive else 1)),
            "Cannot atomically install original Windows migration evidence")
        original_file(file, private=(mode & 0o077) == 0)
    finally:
        temporary.unlink(missing_ok=True)

def open_lock(file):
    canonical(file.parent)
    acl_check(file.parent, private=True)
    if file.exists():
        original_file(file, private=True)
    context = private_create(file, 4)
    handle = context.__enter__()
    try:
        # Security and no-reparse checks after OPEN_ALWAYS also cover the first creation.
        original_file(file, private=True)
    except BaseException:
        context.__exit__(*sys.exc_info())
        raise
    return context

def close_lock(context):
    context.__exit__(None, None, None)
