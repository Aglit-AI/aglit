#!/usr/bin/env python3
"""Validate a release ZIP before invoking the platform's archive extractor."""
import posixpath
import re
import stat
import sys
import zipfile


def inspect(filename, platform):
    if platform not in ("mac", "win"):
        raise ValueError("Unsupported shared release platform")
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
            if platform == "win" and any(
                    part.endswith((".", " ")) or re.search(r'[<>"|?*]', part)
                    or re.match(r'(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', part)
                    for part in parts):
                raise ValueError("Unsafe Windows release ZIP filename")
            if platform == "mac" and parts[0] not in ("Aglit AI.app", "__MACOSX"):
                raise ValueError("Mac ZIP must contain only the shared Aglit AI app")
            if any(part.lower() in (".git", ".codex", "codex-home", "codex-proxy-home")
                   or part.lower() == ".env" or part.lower().startswith(".env.") for part in parts):
                raise ValueError("Private state in shared release ZIP")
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
                        or not resolved.startswith("Aglit AI.app/")):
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


if __name__ == "__main__":
    inspect(*sys.argv[1:])
