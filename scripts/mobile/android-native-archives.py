#!/usr/bin/env python3
"""Keep verified final Android archives outside Cargo's disposable target tree."""
import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory

from android_native_cache import TARGETS, cache_file, digest, load_cache, outputs


@contextmanager
def native_lock(build):
    with (build / "build.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def copy_archive(source, destination, expected):
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".archive-", dir=destination.parent) as temporary:
        candidate = Path(temporary) / "archive.a"
        if sys.platform == "darwin":
            subprocess.run(["/bin/cp", "-c", str(source), str(candidate)], check=True)
        else:
            shutil.copyfile(source, candidate)
        if digest(candidate, owned=True) != expected:
            raise ValueError("Android native archive changed during copy")
        os.replace(candidate, destination)


def sync_archive(build, abi, *, restore):
    record = cache_file(build, abi)
    archive_name = outputs(abi)[0]
    archive = build / archive_name
    if restore and (archive.exists() or archive.is_symlink()):
        return
    if not record.exists() or record.stat().st_size > 65536:
        return
    try:
        value = json.loads(record.read_text())
        if (value["kind"], value["version"], value["abi"]) != ("aglit-android-compiled-inputs-v1", 1, abi):
            return
        expected = value["outputs"][archive_name]
        signature = value["inputSha256"]
    except (json.JSONDecodeError, KeyError, TypeError):
        return
    retained_directory = record.parent / "archives"
    if not retained_directory.exists() and not retained_directory.is_symlink():
        if restore:
            return
        retained_directory.mkdir(mode=0o700)
    info = retained_directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Private Android archive directory required")
    retained = retained_directory / (abi + ".a")
    if archive.resolve() != archive:
        raise ValueError("Original Android native archive path required")
    if restore:
        if retained.is_file() and digest(retained, owned=True) == expected:
            # This only supplies candidate bytes. The original preparation
            # command still validates the current key and all outputs.
            copy_archive(retained, archive, expected)
    elif load_cache(build, abi, signature):
        if not retained.is_file() or digest(retained, owned=True) != expected:
            copy_archive(archive, retained, expected)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--build-dir", required=True, type=Path)
    parser.add_argument("--ndk", required=True)
    parser.add_argument("--abis", required=True)
    args = parser.parse_args()
    abis = args.abis.split(",")
    if len(set(abis)) != len(abis) or any(abi not in TARGETS for abi in abis):
        parser.error("A unique list of supported Android ABIs is required")
    build = args.build_dir.resolve()
    root = Path(__file__).resolve().parents[2]
    if build == root or root in build.parents:
        parser.error("Native compiler output must stay outside the source checkout")
    # A fresh build must let the original preparer initialize cache ownership.
    release = json.loads((root / "packages/runtime-api/provider/codex-release.json").read_text())
    owner = {"kind": "aglit-android-native-inputs-v1", "codexRevision": release["revision"],
             "codexVersion": release["version"]}
    owner_path = build / "owner.json"
    if owner_path.is_file() and json.loads(owner_path.read_text()) == owner:
        with native_lock(build):
            for abi in abis:
                sync_archive(build, abi, restore=True)
    # The native key includes Python and Cargo transport. Match the APK
    # launcher for the shared ARM64 input and keep its single-job limit.
    prepare = [str(Path(__file__).with_name("android-native-inputs.py")),
               "--build-dir", str(build), "--ndk", args.ndk, "--abis"]
    remaining = abis
    pipeline = sys.platform == "darwin" and os.environ.get("AGLIT_PIPELINE_RUN_ID")
    if pipeline and len(abis) > 1 and "arm64-v8a" in abis:
        python = shutil.which("python3", path=str(Path.home() / ".local/bin")) or sys.executable
        subprocess.run([python, *prepare, "arm64-v8a"], check=True, env={
            **os.environ, "CARGO_NET_GIT_FETCH_WITH_CLI": "true", "CARGO_BUILD_JOBS": "1",
        })
        remaining = [abi for abi in abis if abi != "arm64-v8a"]
    # Cargo's bundled transport repeatedly drops the pinned V8 ICU submodule
    # on the Mac release runner. Use system Git for the other ABIs as well.
    # The transport participates in cache validation for each architecture.
    env = {**os.environ, "CARGO_NET_GIT_FETCH_WITH_CLI": "true"} if pipeline else None
    subprocess.run([sys.executable, *prepare, ",".join(remaining)], check=True, env=env)
    with native_lock(build):
        for abi in abis:
            sync_archive(build, abi, restore=False)


if __name__ == "__main__":
    main()
