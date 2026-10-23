#!/usr/bin/env bash

set -euo pipefail

# Enables Chrome/Chromium extension file:// URL access for Aglit managed guests.
# This is intentionally guest-local policy; do not run it on physical transport hosts.

KNOWN_EXTENSION_IDS="${AGLIT_CHROME_EXTENSION_IDS:-bbobmchijgohbkajmidhccpdgmdfinno,eachkimkigjndnpfnaonddkfhpmahpkf,iofbnhmcehcinljmjnjgmneadmpjchag}"

AGLIT_CHROME_NATIVE_CODEX_ONLY=0
if [[ "${1:-}" == "--native-codex-only" && $# -eq 1 ]]; then
  AGLIT_CHROME_NATIVE_CODEX_ONLY=1
elif [[ $# -ne 0 ]]; then
  echo "Usage: $0 [--native-codex-only]" >&2
  exit 2
fi
export AGLIT_CHROME_NATIVE_CODEX_ONLY
if [[ "$AGLIT_CHROME_NATIVE_CODEX_ONLY" == 1 && "$(uname -s)" != Darwin ]]; then
  echo "Native Codex Chrome bootstrap requires macOS" >&2
  exit 1
fi

if [[ "$(uname -s)" == "Darwin" ]]; then
  tmp_script="$(mktemp /tmp/aglit-chrome-file-policy.XXXXXX)"
  trap 'rm -f "$tmp_script"' EXIT
  cat >"${tmp_script}" <<'PY'
import json
import os
import plistlib
import subprocess
import sys
import pwd
import tempfile
import time

known_ids = [
    value.strip()
    for value in os.environ.get("AGLIT_CHROME_EXTENSION_IDS", "bbobmchijgohbkajmidhccpdgmdfinno,eachkimkigjndnpfnaonddkfhpmahpkf,iofbnhmcehcinljmjnjgmneadmpjchag").split(",")
    if value.strip()
]

# Native device migration needs the already-authorized official Codex extension,
# without adding legacy IDs, unrelated Store defaults or file URL permissions.
if os.environ.get("AGLIT_CHROME_NATIVE_CODEX_ONLY") == "1":
    extension_id = "hehggadaopoacecdllhhajmbjkdcmajg"
    update_url = "https://clients2.google.com/service/update2/crx"
    policy_user = pwd.getpwuid(os.getuid()).pw_name
    if os.getuid() == 0:
        raise ValueError("Run native Chrome bootstrap as its original login user")
    expected = {"installation_mode": "force_installed", "update_url": update_url}
    entry = extension_id + ";" + update_url

    policy_phase = "preflight"

    def policy_failure(_type, error, _traceback):
        # Emit only closed stages/categories, never subprocess stderr or policy values.
        status = error.returncode if isinstance(error, subprocess.CalledProcessError) else None
        reason = ("timeout" if isinstance(error, (subprocess.TimeoutExpired, TimeoutError)) else
                  "command" if isinstance(error, subprocess.CalledProcessError) else "validation")
        print(json.dumps({"kind": "aglit-chrome-policy-failed-v1", "phase": policy_phase,
                          "reason": reason, "status": status}), file=sys.stderr, flush=True)

    sys.excepthook = policy_failure

    def merge_policy(payload):
        if not isinstance(payload, dict):
            raise ValueError("Existing managed Chrome preferences must be an object")
        settings = payload.get("ExtensionSettings", {})
        force_list = payload.get("ExtensionInstallForcelist", [])
        if (not isinstance(settings, dict) or not isinstance(force_list, list)
                or not all(isinstance(value, str) for value in force_list)):
            raise ValueError("Existing managed Chrome extension policy has invalid types")
        record = settings.get(extension_id)
        wildcard = settings.get("*")
        if record is None and isinstance(wildcard, dict) and wildcard.get("installation_mode") == "blocked":
            raise ValueError("Explicit Chrome extension restriction is preserved")
        if record is not None and (not isinstance(record, dict)
                or any(record.get(key) != value for key, value in expected.items())):
            raise ValueError("Existing native Chrome extension policy is preserved")
        if any(value.split(";", 1)[0] == extension_id and value != entry for value in force_list):
            raise ValueError("Existing native Chrome extension source is preserved")
        return {**payload, "ExtensionSettings": {**settings, extension_id: record or expected},
                "ExtensionInstallForcelist": force_list if entry in force_list else [*force_list, entry]}

    # MCX creates a root-only user cache. Permission denied is not absence;
    # inspect both fixed Chrome locations without changing their permissions.
    policy_reader = r'''import os, pwd, stat, sys
uid = int(os.environ['SUDO_UID'])
if uid <= 0:
    raise ValueError('Original login user required')
user = pwd.getpwuid(uid).pw_name
filename = sys.argv[1]
if filename not in ('/Library/Managed Preferences/com.google.Chrome.plist',
                    '/Library/Managed Preferences/' + user + '/com.google.Chrome.plist'):
    raise ValueError('Original Chrome policy location required')
try:
    for directory in dict.fromkeys(('/Library', '/Library/Managed Preferences', os.path.dirname(filename))):
        info = os.lstat(directory)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('Original Chrome policy directory required')
    fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW)
except FileNotFoundError:
    raise SystemExit(44)
try:
    before = os.fstat(fd)
    if (not stat.S_ISREG(before.st_mode) or before.st_uid != 0 or before.st_nlink != 1
            or before.st_mode & 0o022 or before.st_size > 1024 * 1024):
        raise ValueError('Original Chrome policy file required')
    data = b''
    while len(data) <= 1024 * 1024:
        chunk = os.read(fd, 1024 * 1024 + 1 - len(data))
        if not chunk:
            break
        data += chunk
    stamp = lambda s: (s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
    if (len(data) != before.st_size or stamp(before) != stamp(os.fstat(fd))
            or stamp(before) != stamp(os.lstat(filename))):
        raise ValueError('Original Chrome policy changed during observation')
    sys.stdout.buffer.write(data)
finally:
    os.close(fd)
'''

    def read_policy(filename):
        observed = subprocess.run(['sudo', '-n', '/usr/bin/python3', '-c', policy_reader, filename],
                                  capture_output=True)
        if observed.returncode == 44 and not observed.stdout and not observed.stderr:
            return None
        observed.check_returncode()
        return plistlib.loads(observed.stdout)

    policy_phase = "policy-paths"
    # Validate every existing restriction before the first policy mutation.
    policies = []
    for policy_path in (
        "/Library/Managed Preferences/com.google.Chrome.plist",
        os.path.join("/Library/Managed Preferences", policy_user, "com.google.Chrome.plist"),
    ):
        payload = read_policy(policy_path)
        policies.append((policy_path, payload, merge_policy(payload if payload is not None else {})))

    # Chrome needs a managed preference source, not merely a plist on disk.
    # On the original guest use the local user's MCX domain, preserving all
    # unrelated domains, keys and explicit extension restrictions.
    policy_phase = "managed-source"
    vm_model = subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.model"], text=True).strip()
    mcx = None
    user_record = "/Users/" + policy_user
    if vm_model.startswith("VirtualMac"):
        exported = subprocess.run(["/usr/bin/dscl", ".", "-mcxexport", user_record, "com.google.Chrome"],
                                  capture_output=True, check=True)
        managed = plistlib.loads(exported.stdout) if exported.stdout.strip() else {}
        if not isinstance(managed, dict) or set(managed) - {"com.google.Chrome"}:
            raise ValueError("Original native Chrome managed domain required")
        domain = managed.get("com.google.Chrome", {})
        if not isinstance(domain, dict):
            raise ValueError("Existing native Chrome managed domain is preserved")
        values = {}
        for key in ("ExtensionInstallForcelist", "ExtensionSettings"):
            setting = domain.get(key)
            if setting is not None:
                if (not isinstance(setting, dict) or set(setting) != {"state", "value"}
                        or setting["state"] != "always"):
                    raise ValueError("Existing native Chrome management state is preserved")
                values[key] = setting["value"]
        mcx = (domain, merge_policy(values))

    changed = False
    mcx_source_changed = False
    refreshed = False
    if mcx is not None:
        policy_phase = "managed-write"
        domain, payload = mcx
        for key in ("ExtensionInstallForcelist", "ExtensionSettings"):
            expected_setting = {"state": "always", "value": payload[key]}
            if domain.get(key) != expected_setting:
                concurrent = subprocess.run(["/usr/bin/dscl", ".", "-mcxexport", user_record, "com.google.Chrome"],
                                            capture_output=True, check=True)
                observed = plistlib.loads(concurrent.stdout) if concurrent.stdout.strip() else {}
                if observed.get("com.google.Chrome", {}) != domain:
                    raise RuntimeError("Concurrent native Chrome management change is preserved")
                subprocess.run(["sudo", "-n", "/usr/bin/dscl", ".", "-mcxset", user_record,
                                "com.google.Chrome", key, "always", plistlib.dumps(payload[key]).decode()],
                               capture_output=True, check=True)
                domain = {**domain, key: expected_setting}
                changed = True
                mcx_source_changed = True
        reread = subprocess.run(["/usr/bin/dscl", ".", "-mcxexport", user_record, "com.google.Chrome"],
                                capture_output=True, check=True)
        actual = plistlib.loads(reread.stdout).get("com.google.Chrome")
        expected_domain = {**domain, **{key: {"state": "always", "value": payload[key]}
                                      for key in ("ExtensionInstallForcelist", "ExtensionSettings")}}
        if actual != expected_domain:
            raise RuntimeError("Native Codex Chrome managed-source readback failed")
        # First-login setup can discard effective MCX state without changing
        # its persisted source. Refresh before Chrome opens in that case.
        # Do not invalidate an unchanged source underneath a running Chrome.
        # Its long-lived CFPreferences view can lose the forced values while
        # caches restart, causing Chrome to remove a policy-installed extension.
        chrome = subprocess.run(["/usr/bin/pgrep", "-u", str(os.getuid()), "-x", "Google Chrome"],
                                capture_output=True)
        if chrome.returncode not in (0, 1):
            raise RuntimeError("Native Chrome process observation unavailable")
        refresh_before_launch = chrome.returncode == 1
        if mcx_source_changed or refresh_before_launch:
            policy_phase = "managed-refresh"
            subprocess.run(["sudo", "-n", "/usr/bin/mcxrefresh", "-n", policy_user],
                           capture_output=True, check=True)
            refreshed = True

    # mcxrefresh removes the global cache and regenerates the protected user
    # cache. Preserve the latter; materialize the global policy only afterwards.
    if mcx is not None:
        policy_phase = "source-continuity"
        latest = subprocess.run(["/usr/bin/dscl", ".", "-mcxexport", user_record, "com.google.Chrome"],
                                capture_output=True, check=True)
        if plistlib.loads(latest.stdout).get("com.google.Chrome") != expected_domain:
            raise RuntimeError("Concurrent native Chrome management change is preserved")
    policy_phase = "policy-write"
    user_policy = read_policy(policies[1][0])
    merge_policy(user_policy if user_policy is not None else {})
    policy_path, before, payload = policies[0]
    current = read_policy(policy_path)
    if current != before and not (refreshed and current is None):
        raise RuntimeError("Concurrent managed Chrome policy change is preserved")
    if current != payload:
        with tempfile.NamedTemporaryFile(prefix="aglit-codex-chrome-", suffix=".plist") as temporary:
            temporary.write(plistlib.dumps(payload, sort_keys=True))
            temporary.flush()
            if read_policy(policy_path) != current:
                raise RuntimeError("Concurrent managed Chrome policy change is preserved")
            subprocess.run(["sudo", "-n", "/bin/mkdir", "-p", "-m", "755", os.path.dirname(policy_path)], check=True)
            subprocess.run(["sudo", "-n", "install", "-o", "root", "-g", "wheel", "-m", "644",
                            temporary.name, policy_path], check=True)
        if read_policy(policy_path) != payload:
            raise RuntimeError("Native Codex Chrome bootstrap readback failed")
        changed = True
    # MCX owns the effective source on VirtualMac. macOS can remove/rebuild its
    # derived global plist, so repairing that cache is not a source transition.
    effective_source_changed = (mcx_source_changed or refresh_before_launch) if mcx is not None else changed
    policy_phase = "preference-refresh"
    if effective_source_changed and os.environ.get("AGLIT_CHROME_REFRESH_PREFERENCE_CACHE", "1") != "0":
        for command in (["/usr/bin/killall", "-u", policy_user, "cfprefsd"],
                        ["sudo", "-n", "/usr/bin/killall", "-u", "root", "cfprefsd"]):
            result = subprocess.run(command, capture_output=True, timeout=10)
            if result.returncode not in (0, 1):
                raise RuntimeError("Native Codex Chrome preference refresh failed")
        # killall returns before launchd has rebuilt the preference service.
        # First login can therefore briefly report a valid mandatory source as
        # unforced. Use fresh native clients until it is visible, then retain
        # the full value/restriction validation below. Never repeat mutations.
        policy_phase = "effective-forced"
        readiness = r'''import ctypes, sys
cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
p = ctypes.c_void_p
cf.CFStringCreateWithCString.argtypes = [p, ctypes.c_char_p, ctypes.c_uint32]
cf.CFStringCreateWithCString.restype = p
cf.CFPreferencesAppSynchronize.argtypes = [p]
cf.CFPreferencesAppSynchronize.restype = ctypes.c_bool
cf.CFPreferencesAppValueIsForced.argtypes = [p, p]
cf.CFPreferencesAppValueIsForced.restype = ctypes.c_bool
cf.CFRelease.argtypes = [p]
app = cf.CFStringCreateWithCString(None, b'com.google.Chrome', 0x08000100)
if not app:
    raise RuntimeError('Native preference application unavailable')
try:
    ready = bool(cf.CFPreferencesAppSynchronize(app))
    for name in (b'ExtensionInstallForcelist', b'ExtensionSettings'):
        key = cf.CFStringCreateWithCString(None, name, 0x08000100)
        if not key:
            raise RuntimeError('Native preference key unavailable')
        try:
            ready = bool(cf.CFPreferencesAppValueIsForced(key, app)) and ready
        finally:
            cf.CFRelease(key)
finally:
    cf.CFRelease(app)
raise SystemExit(0 if ready else 44)
'''
        deadline = time.monotonic() + 30
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Native Codex Chrome preference source did not become ready")
            probe = subprocess.run([sys.executable, "-c", readiness], capture_output=True,
                                   timeout=remaining)
            if probe.returncode == 0 and not probe.stdout and not probe.stderr:
                break
            if probe.returncode != 44 or probe.stdout or probe.stderr:
                raise RuntimeError("Native Codex Chrome preference readiness unavailable")
            time.sleep(min(0.25, max(0, deadline - time.monotonic())))
    # Verify the original login user's effective source through the same native
    # API Chrome uses, not merely the persisted MCX/plist representation.
    policy_phase = "effective-read"
    import ctypes
    cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    pointer = ctypes.c_void_p
    cf.CFStringCreateWithCString.argtypes = [pointer, ctypes.c_char_p, ctypes.c_uint32]
    cf.CFStringCreateWithCString.restype = pointer
    cf.CFPreferencesAppSynchronize.argtypes = [pointer]
    cf.CFPreferencesAppSynchronize.restype = ctypes.c_bool
    cf.CFPreferencesCopyAppValue.argtypes = [pointer, pointer]
    cf.CFPreferencesCopyAppValue.restype = pointer
    cf.CFPreferencesAppValueIsForced.argtypes = [pointer, pointer]
    cf.CFPreferencesAppValueIsForced.restype = ctypes.c_bool
    cf.CFPropertyListCreateData.argtypes = [pointer, pointer, ctypes.c_long, ctypes.c_ulong, pointer]
    cf.CFPropertyListCreateData.restype = pointer
    cf.CFDataGetLength.argtypes = [pointer]
    cf.CFDataGetLength.restype = ctypes.c_long
    cf.CFDataGetBytePtr.argtypes = [pointer]
    cf.CFDataGetBytePtr.restype = pointer
    cf.CFRelease.argtypes = [pointer]
    application = cf.CFStringCreateWithCString(None, b"com.google.Chrome", 0x08000100)
    if not application:
        raise RuntimeError("Native Codex Chrome effective source unavailable")
    try:
        policy_phase = "effective-sync"
        if not cf.CFPreferencesAppSynchronize(application):
            raise RuntimeError("Native Codex Chrome effective source unavailable")
        effective = {}
        for name in ("ExtensionInstallForcelist", "ExtensionSettings"):
            key = cf.CFStringCreateWithCString(None, name.encode("ascii"), 0x08000100)
            value = data = None
            try:
                policy_phase = "effective-forced"
                if not key or not cf.CFPreferencesAppValueIsForced(key, application):
                    raise RuntimeError("Native Codex Chrome effective source is not mandatory")
                policy_phase = "effective-value"
                value = cf.CFPreferencesCopyAppValue(key, application)
                if not value:
                    raise RuntimeError("Native Codex Chrome effective source is missing")
                policy_phase = "effective-format"
                data = cf.CFPropertyListCreateData(None, value, 100, 0, None)
                size = cf.CFDataGetLength(data) if data else 0
                if not 0 < size <= 1024 * 1024:
                    raise RuntimeError("Native Codex Chrome effective source is invalid")
                effective[name] = plistlib.loads(ctypes.string_at(cf.CFDataGetBytePtr(data), size))
            finally:
                for reference in (data, value, key):
                    if reference:
                        cf.CFRelease(reference)
        policy_phase = "effective-mismatch"
        effective_settings = effective["ExtensionSettings"]
        effective_list = effective["ExtensionInstallForcelist"]
        effective_record = effective_settings.get(extension_id) if isinstance(effective_settings, dict) else None
        if (not isinstance(effective_record, dict)
                or any(effective_record.get(key) != value for key, value in expected.items())
                or not isinstance(effective_list, list) or effective_list.count(entry) != 1
                or any(not isinstance(value, str) or (value.split(";", 1)[0] == extension_id and value != entry)
                       for value in effective_list)):
            raise RuntimeError("Native Codex Chrome effective source did not match")
    finally:
        cf.CFRelease(application)
    print(json.dumps({"nativeCodexPolicyInstalled": True, "changed": changed,
                      "browserAcceptanceRequired": True}))
    raise SystemExit(0)

def discover_ids():
    roots = [
        os.path.expanduser("~/Library/Application Support/Google/Chrome"),
        os.path.expanduser("~/Library/Application Support/Chromium"),
    ]
    ids = []
    for root in roots:
        if not os.path.isdir(root):
            continue
        # Read only registered profile metadata, never walk browser data/caches.
        profile_names = {"Default"}
        try:
            with open(os.path.join(root, "Local State"), encoding="utf-8") as handle:
                registered = (json.load(handle).get("profile") or {}).get("info_cache") or {}
            if isinstance(registered, dict):
                profile_names.update(list(registered)[:32])
        except (OSError, ValueError):
            pass
        for profile_name in sorted(profile_names):
            if not isinstance(profile_name, str) or profile_name in (".", "..") or "/" in profile_name or "\\" in profile_name:
                continue
            pref_path = os.path.join(root, profile_name, "Preferences")
            if not os.path.isfile(pref_path):
                continue
            try:
                with open(pref_path, "r", encoding="utf-8") as handle:
                    prefs = json.load(handle)
            except Exception:
                continue
            settings = (((prefs.get("extensions") or {}).get("settings")) or {})
            if not isinstance(settings, dict):
                continue
            for extension_id, record in settings.items():
                if not isinstance(record, dict):
                    continue
                manifest = record.get("manifest") if isinstance(record.get("manifest"), dict) else {}
                name = manifest.get("name")
                path_value = record.get("path")
                if name in {"Aglit AI", "Aglit AI (Dev)"} or (
                    isinstance(path_value, str) and "chrome-extension" in path_value
                ):
                    ids.append(extension_id)
    return ids

# Resolve the existing per-device Aglit identity without walking browser data.
managed_ids_from_metadata = []
policy_home = os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~")
metadata_support = "Library/Application Support/Aglit AI" if os.uname().sysname == "Darwin" else ".config/Aglit AI"
metadata_file = os.path.join(policy_home, metadata_support, "deploy", "chrome-extension-managed", "metadata.json")
try:
    if not os.path.islink(metadata_file) and os.path.getsize(metadata_file) <= 4096:
        with open(metadata_file, encoding="utf-8") as handle:
            managed_metadata = json.load(handle)
        managed_id = managed_metadata.get("extensionId") if isinstance(managed_metadata, dict) else None
        if isinstance(managed_id, str) and len(managed_id) == 32 and all(char in "abcdefghijklmnop" for char in managed_id):
            managed_ids_from_metadata.append(managed_id)
except (OSError, ValueError):
    pass

# Keep native Codex IDs separate from legacy Aglit retirement candidates.
codex_ids = {"hehggadaopoacecdllhhajmbjkdcmajg", "odlomjlbamekndcpllcnffbgeohgkmjh"}
extension_ids = sorted({*known_ids, *discover_ids(), *managed_ids_from_metadata, *codex_ids})
if not extension_ids:
    raise SystemExit("No Aglit Chrome extension ids resolved for policy install")

policy_path = "/Library/Preferences/com.google.Chrome.plist"
payload = {}
if os.path.exists(policy_path):
    try:
        with open(policy_path, "rb") as handle:
            loaded = plistlib.load(handle)
        if isinstance(loaded, dict):
            payload = loaded
    except Exception:
        payload = {}

settings = payload.get("ExtensionSettings")
if not isinstance(settings, dict):
    settings = {}

for extension_id in extension_ids:
    record = settings.get(extension_id)
    if not isinstance(record, dict):
        record = {}
    record["file_url_navigation_allowed"] = True
    settings[extension_id] = record

payload["ExtensionSettings"] = settings
# Third-party Store defaults remain separate from Aglit/Codex file URL grants.
# Official identity/permission review: docs/managed-default-chrome-extensions.md.
replacement_ready = False
try:
    support = "Library/Application Support/Aglit AI" if sys.platform == "darwin" else ".config/Aglit AI"
    user_root = os.path.join(os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~"), support)
    receipt_path = os.path.join(user_root, "webauthn-proxy", "replacement-accepted.json")
    metadata_path = os.path.join(user_root, "deploy", "chrome-extension-managed", "metadata.json")
    if not os.path.islink(receipt_path) and os.path.getsize(receipt_path) <= 4096:
        with open(receipt_path, "r", encoding="utf-8") as handle:
            receipt = json.load(handle)
        with open(metadata_path, "r", encoding="utf-8") as handle:
            metadata = json.load(handle)
        replacement_ready = isinstance(receipt, dict) and isinstance(metadata, dict) and receipt.get("version") == metadata.get("version") and receipt.get("extensionId") == metadata.get("extensionId") and receipt.get("features") == ["userScripts", "webAuthenticationProxy"]
except (OSError, ValueError):
    pass
default_store_ids = ["hehggadaopoacecdllhhajmbjkdcmajg", "dknlfmjaanfblgfdfebhijalfmhmjjjo"]
force_list = payload.get("ExtensionInstallForcelist", [])
if not isinstance(force_list, list) or not all(isinstance(entry, str) for entry in force_list):
    raise ValueError("Existing ExtensionInstallForcelist must be a list of strings")
force_list[:] = [entry for entry in force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
for default_store_id in default_store_ids:
    if not any(entry.split(";", 1)[0] == default_store_id for entry in force_list):
        force_list.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
payload["ExtensionInstallForcelist"] = force_list

# Force installation must be mandatory on macOS. Ordinary /Library/Preferences
# values are recommended and Chrome rejects recommended force-install policies.
managed_policy_path = "/Library/Managed Preferences/com.google.Chrome.plist"
managed_payload = {}
if os.path.exists(managed_policy_path):
    with open(managed_policy_path, "rb") as handle:
        managed_payload = plistlib.load(handle)
    if not isinstance(managed_payload, dict):
        raise ValueError("Existing managed Chrome preferences must be an object")
managed_before = plistlib.dumps(managed_payload, sort_keys=True)
managed_force_list = managed_payload.setdefault("ExtensionInstallForcelist", [])
if not isinstance(managed_force_list, list) or not all(isinstance(entry, str) for entry in managed_force_list):
    raise ValueError("Existing managed ExtensionInstallForcelist must be a list of strings")
managed_force_list[:] = [entry for entry in managed_force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
for default_store_id in default_store_ids:
    if not any(entry.split(";", 1)[0] == default_store_id for entry in managed_force_list):
        managed_force_list.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
native_settings = managed_payload.setdefault("ExtensionSettings", {})
if not isinstance(native_settings, dict):
    raise ValueError("Existing mandatory ExtensionSettings must be an object")
# Put file navigation grants in the effective mandatory layer as well.
for extension_id in extension_ids:
    file_record = native_settings.setdefault(extension_id, {})
    if not isinstance(file_record, dict):
        raise ValueError("Existing extension setting must be an object")
    file_record["file_url_navigation_allowed"] = True
native_record = native_settings.setdefault("hehggadaopoacecdllhhajmbjkdcmajg", {})
if not isinstance(native_record, dict):
    raise ValueError("Existing native Codex extension setting must be an object")
native_record.update(installation_mode="force_installed", update_url="https://clients2.google.com/service/update2/crx")
managed_tmp_path = "/tmp/com.google.Chrome.aglit-nopecha-policy.plist"
with open(managed_tmp_path, "wb") as handle:
    plistlib.dump(managed_payload, handle, sort_keys=True)
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(managed_policy_path)], check=True)
subprocess.run(["sudo", "-n", "cp", managed_tmp_path, managed_policy_path], check=True)
subprocess.run(["sudo", "-n", "chmod", "644", managed_policy_path], check=True)
subprocess.run(["sudo", "-n", "chown", "root:wheel", managed_policy_path], check=False)

# A previously managed profile can override machine-level extension policy.
# Create the per-user mandatory layer on fresh installs and preserve existing settings.
import pwd
import tempfile
policy_user = pwd.getpwuid(os.getuid()).pw_name
policy_changed = managed_before != plistlib.dumps(managed_payload, sort_keys=True)
user_policy_path = os.path.join("/Library/Managed Preferences", policy_user, "com.google.Chrome.plist")
user_payload = {}
if os.path.isfile(user_policy_path):
    with open(user_policy_path, "rb") as handle:
        user_payload = plistlib.load(handle)
if not isinstance(user_payload, dict):
    raise ValueError("Existing per-user Chrome preferences must be an object")
user_before = plistlib.dumps(user_payload, sort_keys=True)
user_force = user_payload.setdefault("ExtensionInstallForcelist", [])
if not isinstance(user_force, list) or not all(isinstance(entry, str) for entry in user_force):
    raise ValueError("Existing per-user force-install policy must be a list of strings")
for default_store_id in default_store_ids:
    if not any(entry.split(";", 1)[0] == default_store_id for entry in user_force):
        user_force.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
user_settings = user_payload.setdefault("ExtensionSettings", {})
if not isinstance(user_settings, dict):
    raise ValueError("Existing per-user ExtensionSettings must be an object")
# Put file navigation grants in the effective mandatory layer as well.
for extension_id in extension_ids:
    file_record = user_settings.setdefault(extension_id, {})
    if not isinstance(file_record, dict):
        raise ValueError("Existing extension setting must be an object")
    file_record["file_url_navigation_allowed"] = True
user_native = user_settings.setdefault("hehggadaopoacecdllhhajmbjkdcmajg", {})
if not isinstance(user_native, dict):
    raise ValueError("Existing per-user Codex setting must be an object")
user_native.update(installation_mode="force_installed", update_url="https://clients2.google.com/service/update2/crx")
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(user_policy_path)], check=True)
with tempfile.NamedTemporaryFile(prefix="aglit-chrome-user-policy-", suffix=".plist") as temporary:
    plistlib.dump(user_payload, temporary)
    temporary.flush()
    subprocess.run(["sudo", "-n", "install", "-o", "root", "-g", "wheel", "-m", "644", temporary.name, user_policy_path], check=True)
policy_changed = policy_changed or user_before != plistlib.dumps(user_payload, sort_keys=True)
if policy_changed and os.environ.get("AGLIT_CHROME_REFRESH_PREFERENCE_CACHE", "1") != "0":
    for command in (["/usr/bin/killall", "-u", policy_user, "cfprefsd"], ["sudo", "-n", "/usr/bin/killall", "-u", "root", "cfprefsd"]):
        result = subprocess.run(command, capture_output=True, timeout=10)
        if result.returncode not in (0, 1):
            raise RuntimeError("Managed Chrome preference cache refresh failed")



tmp_path = "/tmp/com.google.Chrome.aglit-file-url-policy.plist"
with open(tmp_path, "wb") as handle:
    plistlib.dump(payload, handle, sort_keys=True)
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(policy_path)], check=True)
subprocess.run(["sudo", "-n", "cp", tmp_path, policy_path], check=True)
subprocess.run(["sudo", "-n", "chmod", "644", policy_path], check=True)
subprocess.run(["sudo", "-n", "chown", "root:wheel", policy_path], check=False)
print("Installed Chrome file URL policy for extension ids: " + ", ".join(extension_ids))
PY
  AGLIT_CHROME_EXTENSION_IDS="${KNOWN_EXTENSION_IDS}" /usr/bin/python3 "${tmp_script}"
  rm -f "${tmp_script}"
  exit 0
fi

if [[ "${EUID}" -ne 0 ]]; then
  PYTHON_CMD=(sudo -n env AGLIT_CHROME_EXTENSION_IDS="${KNOWN_EXTENSION_IDS}" AGLIT_POLICY_USER_HOME="${HOME}" python3)
else
  PYTHON_CMD=(env AGLIT_CHROME_EXTENSION_IDS="${KNOWN_EXTENSION_IDS}" AGLIT_POLICY_USER_HOME="${HOME}" python3)
fi

"${PYTHON_CMD[@]}" - <<'PY'
import json
import os
import sys

known_ids = [
    value.strip()
    for value in os.environ.get("AGLIT_CHROME_EXTENSION_IDS", "bbobmchijgohbkajmidhccpdgmdfinno,eachkimkigjndnpfnaonddkfhpmahpkf,iofbnhmcehcinljmjnjgmneadmpjchag").split(",")
    if value.strip()
]

def discover_ids():
    target_home = os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~")
    roots = [
        os.path.join(target_home, ".config/google-chrome"),
        os.path.join(target_home, ".config/chromium"),
    ]
    ids = []
    for root in roots:
        if not os.path.isdir(root):
            continue
        for dirpath, _, filenames in os.walk(root):
            if "Preferences" not in filenames:
                continue
            pref_path = os.path.join(dirpath, "Preferences")
            try:
                with open(pref_path, "r", encoding="utf-8") as handle:
                    prefs = json.load(handle)
            except Exception:
                continue
            settings = (((prefs.get("extensions") or {}).get("settings")) or {})
            if not isinstance(settings, dict):
                continue
            for extension_id, record in settings.items():
                if not isinstance(record, dict):
                    continue
                manifest = record.get("manifest") if isinstance(record.get("manifest"), dict) else {}
                name = manifest.get("name")
                path_value = record.get("path")
                if name in {"Aglit AI", "Aglit AI (Dev)"} or (
                    isinstance(path_value, str) and "chrome-extension" in path_value
                ):
                    ids.append(extension_id)
    return ids

# Resolve the existing per-device Aglit identity without walking browser data.
managed_ids_from_metadata = []
policy_home = os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~")
metadata_support = "Library/Application Support/Aglit AI" if os.uname().sysname == "Darwin" else ".config/Aglit AI"
metadata_file = os.path.join(policy_home, metadata_support, "deploy", "chrome-extension-managed", "metadata.json")
try:
    if not os.path.islink(metadata_file) and os.path.getsize(metadata_file) <= 4096:
        with open(metadata_file, encoding="utf-8") as handle:
            managed_metadata = json.load(handle)
        managed_id = managed_metadata.get("extensionId") if isinstance(managed_metadata, dict) else None
        if isinstance(managed_id, str) and len(managed_id) == 32 and all(char in "abcdefghijklmnop" for char in managed_id):
            managed_ids_from_metadata.append(managed_id)
except (OSError, ValueError):
    pass

# Keep native Codex IDs separate from legacy Aglit retirement candidates.
codex_ids = {"hehggadaopoacecdllhhajmbjkdcmajg", "odlomjlbamekndcpllcnffbgeohgkmjh"}
extension_ids = sorted({*known_ids, *discover_ids(), *managed_ids_from_metadata, *codex_ids})
if not extension_ids:
    raise SystemExit("No Aglit Chrome extension ids resolved for policy install")

for directory in (
    "/etc/opt/chrome/policies/managed",
    "/etc/chromium/policies/managed",
    "/etc/chromium-browser/policies/managed",
    "/var/snap/chromium/common/chromium/policies/managed",
):
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, "aglit-extension-file-url-policy.json")
    # Merge each existing policy file independently; preserve other installs/settings.
    policy = {}
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as handle:
            policy = json.load(handle)
        if not isinstance(policy, dict):
            raise ValueError("Existing managed Chrome policy must be an object")
    settings = policy.setdefault("ExtensionSettings", {})
    if not isinstance(settings, dict):
        raise ValueError("Existing ExtensionSettings must be an object")
    for extension_id in extension_ids:
        record = settings.setdefault(extension_id, {})
        if not isinstance(record, dict):
            raise ValueError("Existing extension settings must be an object")
        record["file_url_navigation_allowed"] = True
    # Third-party Store defaults stay outside the Aglit/Codex file URL grant set.
    replacement_ready = False
    try:
        support = "Library/Application Support/Aglit AI" if sys.platform == "darwin" else ".config/Aglit AI"
        user_root = os.path.join(os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~"), support)
        receipt_path = os.path.join(user_root, "webauthn-proxy", "replacement-accepted.json")
        metadata_path = os.path.join(user_root, "deploy", "chrome-extension-managed", "metadata.json")
        if not os.path.islink(receipt_path) and os.path.getsize(receipt_path) <= 4096:
            with open(receipt_path, "r", encoding="utf-8") as handle:
                receipt = json.load(handle)
            with open(metadata_path, "r", encoding="utf-8") as handle:
                metadata = json.load(handle)
            replacement_ready = isinstance(receipt, dict) and isinstance(metadata, dict) and receipt.get("version") == metadata.get("version") and receipt.get("extensionId") == metadata.get("extensionId") and receipt.get("features") == ["userScripts", "webAuthenticationProxy"]
    except (OSError, ValueError):
        pass
    default_store_ids = ["hehggadaopoacecdllhhajmbjkdcmajg", "dknlfmjaanfblgfdfebhijalfmhmjjjo"]
    force_list = policy.setdefault("ExtensionInstallForcelist", [])
    if not isinstance(force_list, list) or not all(isinstance(entry, str) for entry in force_list):
        raise ValueError("Existing ExtensionInstallForcelist must be a list of strings")
    force_list[:] = [entry for entry in force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
    for default_store_id in default_store_ids:
        if not any(entry.split(";", 1)[0] == default_store_id for entry in force_list):
            force_list.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
    policy_json = json.dumps(policy, indent=2, sort_keys=True) + "\n"
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(policy_json)
    os.chmod(path, 0o644)
print("Installed Chrome/Chromium file URL policy for extension ids: " + ", ".join(extension_ids))
PY
