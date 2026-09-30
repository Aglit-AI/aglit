#!/usr/bin/env python3
"""Preserve a specifically selected, inactive QCOW2 image as a verified gzip archive."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time


def fingerprint(path):
    s = path.stat()
    return s.st_size, s.st_mtime_ns, s.st_ino


def assert_unused(path):
    r = subprocess.run(["lsof", "-nP", str(path)], capture_output=True, text=True, timeout=30)
    if r.returncode != 1 or r.stdout.strip() or r.stderr.strip():
        raise RuntimeError("Image has an open handle or the ownership inventory failed")
    r = subprocess.run(["ps", "-axo", "comm="], capture_output=True, text=True, timeout=15)
    if r.returncode or "qemu" in r.stdout.lower():
        raise RuntimeError("A QEMU runtime exists or its inventory failed")
    r = subprocess.run(["launchctl", "list"], capture_output=True, text=True, timeout=15)
    if r.returncode or "linux" in r.stdout.lower():
        raise RuntimeError("A Linux launch job exists or its inventory failed")


def archive_image(source, archive, expected, *, apply=False, unused=assert_unused):
    source, archive = Path(source).absolute(), Path(archive).absolute()
    if source.resolve() != source or archive.parent.resolve() != archive.parent:
        raise RuntimeError("Symlinked source or archive directory is not allowed")
    if source.suffix != ".qcow2" or archive.suffix != ".gz" or not source.is_file():
        raise RuntimeError("Require a QCOW2 source and gzip destination")
    if source.stat().st_uid != os.getuid() or fingerprint(source) != expected:
        raise RuntimeError("Source ownership or reviewed fingerprint changed")
    with source.open("rb") as f:
        if f.read(4) != b"QFI\xfb":
            raise RuntimeError("Source is not a QCOW2 image")
    unused(source)
    partial = archive.with_name(archive.name + ".partial")
    if archive.exists() or partial.exists():
        raise RuntimeError("Archive already exists; inspect before retry")
    free_before = os.statvfs(source.parent).f_bavail * os.statvfs(source.parent).f_frsize
    digest, count = hashlib.sha256(), 0
    started, last = time.monotonic(), time.monotonic()
    with partial.open("xb") as destination:
        os.chmod(partial, 0o600)
        with gzip.GzipFile(filename="", mode="wb", fileobj=destination, compresslevel=1, mtime=0) as packed:
            with source.open("rb") as original:
                for chunk in iter(lambda: original.read(1024 * 1024), b""):
                    digest.update(chunk)
                    packed.write(chunk)
                    count += len(chunk)
                    time.sleep(max(0, min(.1, count / (48 * 1024 * 1024) - (time.monotonic() - started))))
                    if time.monotonic() - last > 45:
                        print(json.dumps({"archivedGiB": round(count / 2**30, 2)}), flush=True)
                        last = time.monotonic()
        destination.flush()
        os.fsync(destination.fileno())
    if fingerprint(source) != expected or count != expected[0]:
        raise RuntimeError("Source changed during compression; original preserved")
    verified, decoded = hashlib.sha256(), 0
    with gzip.open(partial, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            verified.update(chunk)
            decoded += len(chunk)
    if decoded != count or verified.digest() != digest.digest():
        raise RuntimeError("Archive integrity failed; original preserved")
    os.replace(partial, archive)
    manifest = {"source": str(source), "archive": str(archive), "bytes": count,
                "sha256": digest.hexdigest(), "gzipBytes": archive.stat().st_size,
                "verified": True, "originalRemoved": False,
                "restore": "Decompress this gzip archive to the original QCOW2 path before booting the retired VM."}
    marker = source.with_name(source.name + ".archived.json")
    with marker.open("x") as f:
        os.chmod(marker, 0o600)
        json.dump(manifest, f, indent=2)
        f.flush()
        os.fsync(f.fileno())
    directory = os.open(archive.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    if apply:
        unused(source)
        if fingerprint(source) != expected:
            raise RuntimeError("Source changed before reclaim; original preserved")
        source.unlink()
        manifest["originalRemoved"] = True
        marker.write_text(json.dumps(manifest, indent=2))
    v = os.statvfs(source.parent)
    manifest["freeBytesAfter"] = v.f_bavail * v.f_frsize
    manifest["actualFreeBytesIncrease"] = manifest["freeBytesAfter"] - free_before
    return manifest


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source", required=True)
    p.add_argument("--archive", required=True)
    p.add_argument("--expected-size", required=True, type=int)
    p.add_argument("--expected-mtime-ns", required=True, type=int)
    p.add_argument("--expected-inode", required=True, type=int)
    p.add_argument("--apply", action="store_true")
    args = p.parse_args()
    print(json.dumps(archive_image(args.source, args.archive,
          (args.expected_size, args.expected_mtime_ns, args.expected_inode), apply=args.apply)), flush=True)
