#!/usr/bin/env python3
"""Validate a release ZIP before invoking the platform's archive extractor."""
import json
import posixpath
import re
import stat
import sys
import zipfile

PRIVATE_STATE_NAMES = {
    ".git", ".codex", ".ssh", "codex-home", "codex-proxy-home",
    "app-rsa-key.pem", "auth.json", "sdk-ipc.json", "credentials.json",
}


def windows_path(name):
    if any(part.endswith((".", " ")) or re.search(r'[<>"|?*]', part)
           or re.match(r'(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', part)
           for part in name.rstrip('/').split('/')):
        raise ValueError("Unsafe Windows release ZIP filename")


def inspect(filename, platform, application_name="Aglit AI.app"):
    if platform not in ("mac", "win"):
        raise ValueError("Unsupported shared release platform")
    if application_name not in ('Aglit AI.app', 'Aglit Computer Use (Dev).app', 'Aglit Computer Use (Staging).app'):
        raise ValueError('Exact shared Desktop application required')
    with zipfile.ZipFile(filename) as archive:
        entries = archive.infolist()
        if not entries or len(entries) > 100000:
            raise ValueError("Release ZIP entry limit exceeded")
        seen = set()
        total = 0
        for entry in entries:
            name = entry.filename.rstrip("/")
            parts = name.split("/")
            if (not name or any(part in ("", ".", "..") for part in parts)
                    or any(ord(char) < 32 for char in name)
                    or "\\" in name or ":" in name or entry.flag_bits & 1):
                raise ValueError("Unsafe release ZIP path or encrypted entry")
            key = name.casefold()
            if key in seen:
                raise ValueError("Release ZIP path collision")
            seen.add(key)
            if platform == "win":
                windows_path(name)
            if platform == "mac" and parts[0] not in (application_name, "__MACOSX"):
                raise ValueError("Mac ZIP must contain only the shared Aglit AI app")
            if any(part.lower() in PRIVATE_STATE_NAMES
                   or part.lower() == ".env" or part.lower().startswith(".env.") for part in parts):
                raise ValueError("Private state in shared release ZIP")
            lowered = parts[-1].lower()
            if not entry.is_dir() and lowered in ("cookies", "login data"):
                raise ValueError("Browser credential state in shared release ZIP")
            if lowered.endswith((".pfx", ".p12", ".keychain", ".keychain-db")):
                raise ValueError("Credential store in shared release ZIP")
            if lowered.endswith((".pem", ".key")) and not entry.is_dir():
                if entry.file_size > 1024 * 1024:
                    raise ValueError("Unbounded key material in shared release ZIP")
                key_bytes = archive.read(entry)
                if re.search(rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----", key_bytes):
                    raise ValueError("Private key material in shared release ZIP")
            total += entry.file_size
            if total > 20 * 1024 ** 3 or entry.file_size > 4 * 1024 ** 3:
                raise ValueError("Release ZIP expanded size limit exceeded")
            mode = entry.external_attr >> 16
            if stat.S_ISLNK(mode):
                if platform != "mac" or entry.file_size > 4096:
                    raise ValueError("Unsupported release ZIP link")
                target = archive.read(entry).decode("utf-8")
                resolved = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
                if (target.startswith("/") or "\\" in target or "\x00" in target
                        or not resolved.startswith(application_name+"/")):
                    raise ValueError("Release ZIP link escapes the app")
            elif stat.S_IFMT(mode) and not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
                raise ValueError("Unsupported release ZIP entry type")
        # Do not allow an extractor to write through a link created by an earlier entry.
        links = {entry.filename.rstrip("/").casefold() for entry in entries
                 if stat.S_ISLNK(entry.external_attr >> 16)}
        for name in seen:
            parts = name.split("/")
            if any("/".join(parts[:index]) in links for index in range(1, len(parts))):
                raise ValueError("Release ZIP entry descends through a link")
        return {"expandedBytes": total, "entries": len(entries)}


if __name__ == "__main__":
    print(json.dumps(inspect(*sys.argv[1:])))
