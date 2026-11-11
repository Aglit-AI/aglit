#!/usr/bin/env python3
"""Prepare the same pinned embedded engine for each requested Android ABI."""
import argparse
import fcntl
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
TARGETS = {"arm64-v8a": "aarch64-linux-android", "armeabi-v7a": "armv7-linux-androideabi",
           "x86_64": "x86_64-linux-android", "x86": "i686-linux-android"}
parser = argparse.ArgumentParser()
parser.add_argument("--build-dir", type=Path, required=True)
parser.add_argument("--ndk", type=Path, required=True)
parser.add_argument("--abis", required=True)
args = parser.parse_args()
abis = args.abis.split(",")
if not abis or len(set(abis)) != len(abis) or any(abi not in TARGETS for abi in abis):
    parser.error("A unique list of supported Android ABIs is required")
build = args.build_dir.resolve()
if build == ROOT or ROOT in build.parents:
    parser.error("Native compiler output must stay outside the source checkout")
build.mkdir(parents=True, exist_ok=True)
with (build / "build.lock").open("w") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    release = json.loads((ROOT / "packages/runtime-api/provider/codex-release.json").read_text())
    owner = {"kind": "aglit-android-native-inputs-v1", "codexRevision": release["revision"], "codexVersion": release["version"]}
    owner_path = build / "owner.json"
    if owner_path.exists():
        if json.loads(owner_path.read_text()) != owner:
            raise SystemExit("Native cache belongs to a different build owner")
    elif any(path.name != "build.lock" for path in build.iterdir()):
        raise SystemExit("Existing unowned Android native cache must be preserved")
    else:
        owner_path.write_text(json.dumps(owner))
    # The embedded Codex builder patches a pinned dependency in Cargo's cache.
    # Keep that cache private to this native build and under the same lock.
    cargo_home = build / "cargo-cache"
    cargo_home.mkdir(mode=0o700, exist_ok=True)
    if cargo_home.resolve() != cargo_home or cargo_home.stat().st_uid != os.getuid() or cargo_home.stat().st_mode & 0o077:
        raise SystemExit("Private Android Cargo cache required")
    environment = {**os.environ, "RUSTUP_TOOLCHAIN": "1.95.0", "CARGO_HOME": str(cargo_home)}
    if not subprocess.check_output(["rustc", "--version"], text=True, env=environment).startswith("rustc 1.95.0 ("):
        raise SystemExit("Provision the pinned Rust1.95.0 toolchain before building")
    installed = subprocess.check_output(["rustup", "target", "list", "--installed", "--toolchain", "1.95.0"], text=True, env=environment).splitlines()
    missing = [TARGETS[abi] for abi in abis if TARGETS[abi] not in installed]
    if missing:
        raise SystemExit("Provision Rust targets before building: rustup target add " + " ".join(missing))
    from android_native_cache import input_signature, load_cache, store_cache, native_commands
    for abi in abis:
        proxy = build / "proxy" / abi
        commands = native_commands(ROOT, build, args.ndk, abi)
        signature = input_signature(ROOT, build, args.ndk, environment, commands)
        cached = load_cache(build, abi, signature)
        if not cached and os.environ.get("AGLIT_ANDROID_NATIVE_CACHE_ONLY") == "1":
            raise SystemExit("Verified completed native inputs required for cache-only validation: " + abi)
        if cached:
            print("[native-inputs] Verified completed native inputs for " + abi, flush=True)
        else:
            for command in commands:
                subprocess.run(command, check=True, env=environment)
            # Cargo can initialize its lock on the first successful preparation.
            signature = input_signature(ROOT, build, args.ndk, environment, commands)
            store_cache(build, abi, signature, {
                "kind": "native-commands-completed",
                "sourceCommit": os.environ.get("AGLIT_PACKAGE_CD_SOURCE_COMMIT"),
            })
        shutil.copyfile(proxy / "CLIProxyAPI-LICENSE", build / "licenses/CLIProxyAPI-LICENSE")
        libraries = build / "jniLibs" / abi
        libraries.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(proxy / "libaglit_mobile_proxy.so", libraries / "libaglit_mobile_proxy.so")
