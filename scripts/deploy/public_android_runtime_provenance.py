"""Exact reviewed Android runtime public members; grants no scanner exemption."""
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import stat
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[2]
LOCK_SHA256 = "198ce3bf7f0ed0f57877f785ece93c6791a68e00ff1f3743aee25491b9c67211"
MEMBERS = {
    "assets/NativeComputer/usr/etc/tls/cert.pem": ("ca-certificates", "etc/tls/cert.pem", "certificate-bundle"),
    "assets/NativeComputer/usr/lib/node_modules/npm/docs/output/using-npm/config.html": ("npm", "lib/node_modules/npm/docs/output/using-npm/config.html", "npm-xxxx-example"),
    "assets/NativeComputer/usr/lib/node_modules/npm/node_modules/@npmcli/config/lib/definitions/definitions.js": ("npm", "lib/node_modules/npm/node_modules/@npmcli/config/lib/definitions/definitions.js", "npm-xxxx-example"),
}

def require(value):
    if not value:
        raise ValueError("public-android-runtime-proof-unavailable")

def prove(lock_bytes, archive_root, requests):
    # This version recognizes only the independently reviewed release lock.
    require(type(lock_bytes) is bytes and hashlib.sha256(lock_bytes).hexdigest() == LOCK_SHA256)
    lock = json.loads(lock_bytes)
    require(lock.get("version") == 1 and lock.get("architecture") == "arm64-v8a" and
            lock.get("repository") == "https://packages.termux.dev/apt/termux-main/")
    require(type(requests) is list and len(requests) <= 3)
    payload = runpy.run_path(str(ROOT / "scripts/mobile/prepare-android-computer.py"))["payload"]
    packages = {x["name"]: x for x in lock["packages"]}
    source_cache, result = {}, {}
    for request in requests:
        name = request.get("member")
        require(type(name) is str)
        logical = name.removeprefix("base/")
        if logical not in MEMBERS:
            continue
        package, relative, role = MEMBERS[logical]
        if package not in source_cache:
            pinned = packages[package]
            file = Path(archive_root) / (package + ".deb")
            before = file.lstat()
            require(stat.S_ISREG(before.st_mode) and not file.is_symlink() and
                    before.st_uid == os.getuid() and not before.st_mode & 0o022 and
                    0 < before.st_size == pinned["size"] <= 128 * 1024**2)
            with os.fdopen(os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb") as stream:
                raw = stream.read(128 * 1024**2 + 1)
            after = file.lstat()
            require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
                    (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns))
            require(hashlib.sha256(raw).hexdigest() == pinned["sha256"])
            source_cache[package] = tarfile.open(fileobj=io.BytesIO(payload(raw)), mode="r:*")
        archive = source_cache[package]
        wanted = "data/data/com.termux/files/usr/" + relative
        matches = [m for m in archive.getmembers() if m.name.removeprefix("./") == wanted]
        require(len(matches) == 1 and matches[0].isfile() and 0 < matches[0].size <= 5 * 1024**2)
        original = archive.extractfile(matches[0]).read(5 * 1024**2 + 1)
        digest = hashlib.sha256(original).hexdigest()
        if request.get("bytes") != len(original) or request.get("sha256") != digest:
            continue
        result[name] = {"role": role, "package": package, "version": packages[package]["version"],
                        "packageSha256": packages[package]["sha256"], "sourceLockSha256": LOCK_SHA256,
                        "memberSha256": digest, "bytes": len(original)}
    return result

if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(65537)
        require(len(raw) <= 65536)
        result = prove((ROOT / "packages/mobile-app/native/android-computer/runtime.lock.json").read_bytes(),
                       Path.home() / ".aglit-ai/pipelines/mobile-native-computer/downloads", json.loads(raw))
        print(json.dumps(result))
    except Exception:
        print("public-android-runtime-proof-unavailable", file=sys.stderr)
        raise SystemExit(1)
