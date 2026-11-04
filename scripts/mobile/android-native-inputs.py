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
    environment = {**os.environ, "RUSTUP_TOOLCHAIN": "1.95.0"}
    if not subprocess.check_output(["rustc", "--version"], text=True, env=environment).startswith("rustc 1.95.0 ("):
        raise SystemExit("Provision the pinned Rust1.95.0 toolchain before building")
    installed = subprocess.check_output(["rustup", "target", "list", "--installed", "--toolchain", "1.95.0"], text=True, env=environment).splitlines()
    missing = [TARGETS[abi] for abi in abis if TARGETS[abi] not in installed]
    if missing:
        raise SystemExit("Provision Rust targets before building: rustup target add " + " ".join(missing))
    for abi in abis:
        subprocess.run([sys.executable, str(ROOT / "scripts/mobile/build-codex-embed.py"),
                        "--build-dir", str(build), "--android-ndk", str(args.ndk),
                        "--target", TARGETS[abi], "--release", "--jobs", "2"], check=True, env=environment)
        proxy = build / "proxy" / abi
        subprocess.run([sys.executable, str(ROOT / "scripts/mobile/cli-proxy-embed/build.py"),
                        "--source-archive", str(Path.home() / ".aglit-ai/toolchains/cliproxyapi-ceb045a129d43f805e93a5e4aef3a59b108f34f7.tar.gz"),
                        "--go", str(Path.home() / ".aglit-ai/toolchains/go1.26.10/bin/go"),
                        "--output", str(proxy), "--cache-root", str(build / "go-cache"),
                        "--target", "android", "--android-abi", abi, "--android-ndk", str(args.ndk)], check=True, env=environment)
        shutil.copyfile(proxy / "CLIProxyAPI-LICENSE", build / "licenses/CLIProxyAPI-LICENSE")
        libraries = build / "jniLibs" / abi
        libraries.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(proxy / "libaglit_mobile_proxy.so", libraries / "libaglit_mobile_proxy.so")
