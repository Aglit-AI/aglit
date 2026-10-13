#!/usr/bin/env bash

set -euo pipefail

# Enables Chrome/Chromium extension file:// URL access for Aglit managed guests.
# This is intentionally guest-local policy; do not run it on physical transport hosts.

KNOWN_EXTENSION_IDS="${AGLIT_CHROME_EXTENSION_IDS:-bbobmchijgohbkajmidhccpdgmdfinno,eachkimkigjndnpfnaonddkfhpmahpkf,iofbnhmcehcinljmjnjgmneadmpjchag}"

if [[ "$(uname -s)" == "Darwin" ]]; then
  tmp_script="$(mktemp /tmp/aglit-chrome-file-policy.XXXXXX)"
  cat >"${tmp_script}" <<'PY'
import json
import os
import plistlib
import subprocess
import sys

known_ids = [
    value.strip()
    for value in os.environ.get("AGLIT_CHROME_EXTENSION_IDS", "bbobmchijgohbkajmidhccpdgmdfinno,eachkimkigjndnpfnaonddkfhpmahpkf,iofbnhmcehcinljmjnjgmneadmpjchag").split(",")
    if value.strip()
]

def discover_ids():
    roots = [
        os.path.expanduser("~/Library/Application Support/Google/Chrome"),
        os.path.expanduser("~/Library/Application Support/Chromium"),
    ]
    ids = []
    for root in roots:
        if not os.path.isdir(root):
            continue
        for dirpath, _, filenames in os.walk(root):
            if os.path.basename(dirpath) != "Extensions" and "Preferences" not in filenames:
                continue
            pref_path = os.path.join(dirpath, "Preferences")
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

extension_ids = sorted({*known_ids, *discover_ids()})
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
# Default Store install; deliberately separate from Aglit file URL grants.
# Official identity/permission review: docs/managed-default-chrome-extensions.md.
replacement_ready = False
try:
    receipt_root = "Library/Application Support/Aglit AI" if sys.platform == "darwin" else ".config/Aglit AI"
    receipt_path = os.path.join(os.path.expanduser("~"), receipt_root, "webauthn-proxy", "replacement-accepted.json")
    if not os.path.islink(receipt_path) and os.path.getsize(receipt_path) <= 4096:
        with open(receipt_path, "r", encoding="utf-8") as handle:
            receipt = json.load(handle)
        replacement_ready = isinstance(receipt, dict) and receipt.get("version") == "1.2.67" and receipt.get("features") == ["userScripts", "webAuthenticationProxy"]
except (OSError, ValueError):
    pass
default_store_ids = ["dknlfmjaanfblgfdfebhijalfmhmjjjo", "bbobmchijgohbkajmidhccpdgmdfinno"]
force_list = payload.get("ExtensionInstallForcelist", [])
if not isinstance(force_list, list) or not all(isinstance(entry, str) for entry in force_list):
    raise ValueError("Existing ExtensionInstallForcelist must be a list of strings")
force_list[:] = [entry for entry in force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
aglit_settings = payload.setdefault("ExtensionSettings", {})
if not isinstance(aglit_settings, dict):
    raise ValueError("Existing ExtensionSettings must be an object")
aglit_record = aglit_settings.setdefault("bbobmchijgohbkajmidhccpdgmdfinno", {})
if not isinstance(aglit_record, dict):
    raise ValueError("Existing Aglit extension settings must be an object")
aglit_record.update({"installation_mode": "force_installed", "update_url": "https://clients2.google.com/service/update2/crx", "minimum_version_required": "1.2.67"})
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
managed_force_list = managed_payload.setdefault("ExtensionInstallForcelist", [])
if not isinstance(managed_force_list, list) or not all(isinstance(entry, str) for entry in managed_force_list):
    raise ValueError("Existing managed ExtensionInstallForcelist must be a list of strings")
managed_force_list[:] = [entry for entry in managed_force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
managed_aglit_settings = payload.setdefault("ExtensionSettings", {})
if not isinstance(aglit_settings, dict):
    raise ValueError("Existing ExtensionSettings must be an object")
aglit_record = aglit_settings.setdefault("bbobmchijgohbkajmidhccpdgmdfinno", {})
if not isinstance(aglit_record, dict):
    raise ValueError("Existing Aglit extension settings must be an object")
aglit_record.update({"installation_mode": "force_installed", "update_url": "https://clients2.google.com/service/update2/crx", "minimum_version_required": "1.2.67"})
for default_store_id in default_store_ids:
    if not any(entry.split(";", 1)[0] == default_store_id for entry in managed_force_list):
        managed_force_list.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
managed_tmp_path = "/tmp/com.google.Chrome.aglit-nopecha-policy.plist"
with open(managed_tmp_path, "wb") as handle:
    plistlib.dump(managed_payload, handle, sort_keys=True)
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(managed_policy_path)], check=True)
subprocess.run(["sudo", "-n", "cp", managed_tmp_path, managed_policy_path], check=True)
subprocess.run(["sudo", "-n", "chmod", "644", managed_policy_path], check=True)
subprocess.run(["sudo", "-n", "chown", "root:wheel", managed_policy_path], check=False)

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

extension_ids = sorted({*known_ids, *discover_ids()})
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
    # Default Store install stays outside Aglit's file URL permission set.
    replacement_ready = False
    try:
        receipt_root = "Library/Application Support/Aglit AI" if sys.platform == "darwin" else ".config/Aglit AI"
        receipt_path = os.path.join(os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~"), receipt_root, "webauthn-proxy", "replacement-accepted.json")
        if not os.path.islink(receipt_path) and os.path.getsize(receipt_path) <= 4096:
            with open(receipt_path, "r", encoding="utf-8") as handle:
                receipt = json.load(handle)
            replacement_ready = isinstance(receipt, dict) and receipt.get("version") == "1.2.67" and receipt.get("features") == ["userScripts", "webAuthenticationProxy"]
    except (OSError, ValueError):
        pass
    default_store_ids = ["dknlfmjaanfblgfdfebhijalfmhmjjjo", "bbobmchijgohbkajmidhccpdgmdfinno"]
    force_list = policy.setdefault("ExtensionInstallForcelist", [])
    if not isinstance(force_list, list) or not all(isinstance(entry, str) for entry in force_list):
        raise ValueError("Existing ExtensionInstallForcelist must be a list of strings")
    force_list[:] = [entry for entry in force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
    aglit_record = settings.setdefault("bbobmchijgohbkajmidhccpdgmdfinno", {})
    if not isinstance(aglit_record, dict):
        raise ValueError("Existing Aglit extension settings must be an object")
    aglit_record.update({"installation_mode": "force_installed", "update_url": "https://clients2.google.com/service/update2/crx", "minimum_version_required": "1.2.67"})
    for default_store_id in default_store_ids:
        if not any(entry.split(";", 1)[0] == default_store_id for entry in force_list):
            force_list.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
    policy_json = json.dumps(policy, indent=2, sort_keys=True) + "\n"
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(policy_json)
    os.chmod(path, 0o644)
print("Installed Chrome/Chromium file URL policy for extension ids: " + ", ".join(extension_ids))
PY
