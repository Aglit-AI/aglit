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

policy = {
    "ExtensionSettings": {
        extension_id: {"file_url_navigation_allowed": True}
        for extension_id in extension_ids
    }
}
policy_json = json.dumps(policy, indent=2, sort_keys=True) + "\n"
for directory in (
    "/etc/opt/chrome/policies/managed",
    "/etc/chromium/policies/managed",
    "/etc/chromium-browser/policies/managed",
    "/var/snap/chromium/common/chromium/policies/managed",
):
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, "aglit-extension-file-url-policy.json")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(policy_json)
    os.chmod(path, 0o644)
print("Installed Chrome/Chromium file URL policy for extension ids: " + ", ".join(extension_ids))
PY
