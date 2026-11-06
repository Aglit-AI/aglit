#!/usr/bin/env python3
"""Explicit, provenance-preserving transition from the completed 7a Android cache.
Only the reviewed browser-only input changes may differ. This grants no release
or Store acceptance. The ordinary native cache format and build remain unchanged.
"""
import argparse
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

BASELINE = "7a832d0d24888a3348903e51ae25066e0848aac8"
BROWSER_INPUTS = frozenset([
    "scripts/mobile/build-folder-sync-browser.cjs",
    "scripts/mobile/folder-sync-browser/adapters.mjs",
    "scripts/mobile/folder-sync-browser/crypto.cjs",
    "scripts/mobile/folder-sync-browser/entry.mjs",
    "scripts/mobile/folder-sync-browser/globals.mjs",
    "scripts/mobile/folder-sync-vite-plugin.cjs",
])
KIND = "verified-browser-only-native-input-transition"
ROOT = Path(__file__).resolve().parents[2]


def need(value, message):
    if not value:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def git(root, *args):
    return subprocess.check_output(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", *args],
        cwd=root, timeout=15, stderr=subprocess.PIPE,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
    )


def git_inputs(root, revision):
    need(re.fullmatch("[a-f0-9]{40}", revision), "Exact source commit required")
    rows = git(root, "ls-tree", "-r", "-z", revision, "--", "scripts/mobile",
               "packages/mobile-app/native/codex",
               "packages/runtime-api/provider/codex-release.json").split(b"\0")
    inputs = {}
    for row in filter(None, rows):
        entry, raw_name = row.split(b"\t", 1)
        mode, kind, oid = entry.split()
        name = raw_name.decode()
        if "__pycache__" in Path(name).parts or name.endswith(".pyc"):
            continue
        need(mode in (b"100644", b"100755") and kind == b"blob",
             "Original regular compiler input required")
        data = git(root, "cat-file", "blob", oid.decode())
        need(len(data) <= 8 * 1024 * 1024, "Bounded compiler source required")
        inputs[name] = {"bytes": len(data), "sha256": sha(data)}
    need(5 <= len(inputs) <= 512, "Bounded complete native source input set required")
    return inputs


def changed_browser_inputs(before, after):
    changed = sorted(name for name in set(before) | set(after)
                     if before.get(name) != after.get(name))
    need(changed and set(changed) <= BROWSER_INPUTS,
         "Only the reviewed browser inputs may change; native compiler inputs differ")
    return [{"path": name, "before": before.get(name), "after": after.get(name)}
            for name in changed]


def signature(cache, inputs, build, ndk, environment, commands):
    # Reconstruct the unchanged v1 material, then require exact agreement with
    # both the original saved key and the ordinary current filesystem key.
    go_names = {"GOOS", "GOARCH", "GOFLAGS", "CGO_ENABLED", "CGO_CFLAGS", "CGO_CXXFLAGS",
                "CGO_LDFLAGS", "GOTOOLCHAIN", "GOEXPERIMENT", "SOURCE_DATE_EPOCH"}
    flags = {key: value for key, value in environment.items()
             if key.startswith(("RUST", "CARGO_", "CC_", "CXX_", "AR_")) or
             key in go_names or key in {"CC", "CXX", "AR", "CFLAGS", "CXXFLAGS",
                                        "LDFLAGS", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH"}}
    lock = build / "aglit-codex-embed/Cargo.lock"
    archive = Path(commands[1][commands[1].index("--source-archive") + 1])
    value = {"version": 1, "inputs": inputs, "commands": commands,
             "toolchain": cache.toolchain_identity(ndk, environment),
             "cargoLock": cache.digest(lock) if lock.exists() else None,
             "proxySourceArchive": cache.digest(archive), "environment": flags}
    return sha(json.dumps(value, sort_keys=True, separators=(",", ":")).encode())


def private_read(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and
             s.st_nlink == 1 and not s.st_mode & 0o077 and s.st_size <= 65536,
             "Original private bounded cache record required")
        raw = os.read(fd, 65537)
        after = os.fstat(fd)
        need((s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns) ==
             (after.st_dev, after.st_ino, len(raw), after.st_mtime_ns),
             "Cache record changed")
        return raw
    finally:
        os.close(fd)


def exclusive(path, raw):
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                     getattr(os, "O_NOFOLLOW", 0), 0o600)
    except FileExistsError:
        need(private_read(path) == raw, "Existing transition evidence differs")
        return
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
    except BaseException:
        raise


def directory(path):
    path.mkdir(mode=0o700, exist_ok=True)
    s = path.lstat()
    need(stat.S_ISDIR(s.st_mode) and not path.is_symlink() and
         path.resolve() == path and s.st_uid == os.getuid() and
         not s.st_mode & 0o077, "Private original transition directory required")


def original_record(cache, build, abi, target, old_key, new_key):
    current_path = cache.cache_file(build, abi)
    current_raw = private_read(current_path)
    current = json.loads(current_raw)
    provenance = current.get("provenance", {})
    adopted = provenance.get("kind") == KIND
    if adopted:
        old_sha = provenance.get("previousRecordSha256", "")
        need(re.fullmatch("[a-f0-9]{64}", old_sha), "Original archived cache hash required")
        raw = private_read(current_path.parent / "browser-transitions-v1" / (old_sha + ".json"))
        need(sha(raw) == old_sha, "Original cache archive differs")
    else:
        raw = current_raw
    original = json.loads(raw)
    need(set(original) == {"kind", "version", "abi", "inputSha256", "outputs", "provenance"} and
         original["kind"] == "aglit-android-compiled-inputs-v1" and original["version"] == 1 and
         original["abi"] == abi and original["inputSha256"] == old_key and
         original["provenance"] == {"kind": "native-commands-completed", "sourceCommit": BASELINE},
         "Original completed baseline compilation proof required")
    need(set(original["outputs"]) == set(cache.outputs(abi)),
         "Complete original native output inventory required")
    for name, expected in original["outputs"].items():
        need(cache.digest(build / name, owned=True) == expected, "Original native output differs")
    if adopted:
        need(set(provenance) == {"kind", "sourceCommit", "admittedSource",
                                 "previousRecordSha256", "planSha256"} and
             provenance["sourceCommit"] == BASELINE and provenance["admittedSource"] == target and
             current["inputSha256"] == new_key and cache.load_cache(build, abi, new_key),
             "Existing transition belongs to another source or output")
    return {"currentRaw": current_raw, "originalRaw": raw, "adopted": adopted,
            "currentProvenance": provenance, "oldKey": old_key, "newKey": new_key,
            "oldRecordSha256": sha(raw), "outputs": original["outputs"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-dir", type=Path, required=True)
    parser.add_argument("--ndk", type=Path, required=True)
    parser.add_argument("--target-source", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-plan")
    args = parser.parse_args()
    need(sys.platform == "darwin", "Original native Mac producer required")
    identity = subprocess.check_output(
        ["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], timeout=10)
    need(re.search(rb'"IOPlatformUUID"\s*=\s*"19DFE615-B38A-5E74-9673-5221EB227312"',
                   identity), "Original Mike production builder required")
    root, build, ndk = ROOT, args.build_dir.absolute(), args.ndk.absolute()
    need(root.resolve() == root and build.resolve() == build and ndk.resolve() == ndk and
         root != build and root not in build.parents and build.stat().st_uid == os.getuid(),
         "Original source and external native build directory required")
    need(re.fullmatch("[a-f0-9]{40}", args.target_source), "Exact admitted target source required")
    owner = json.loads(private_read(root.parent / "source-owner.json"))
    need(owner.get("kind") == "aglit-pipeline-reusable-source-v1" and
         owner.get("owner") == "cli-full-release-20261105-android" and
         owner.get("directory") == str(root) and owner.get("sourceCommit") == args.target_source,
         "Original Android target source receipt required")
    need(git(root, "rev-parse", "HEAD").decode().strip() == args.target_source and
         not git(root, "status", "--porcelain", "--untracked-files=no").strip(),
         "Unchanged committed target source required")
    git(root, "merge-base", "--is-ancestor", BASELINE, args.target_source)
    before, after = git_inputs(root, BASELINE), git_inputs(root, args.target_source)
    changes = changed_browser_inputs(before, after)
    need(git(root, "show", BASELINE + ":scripts/mobile/android_native_cache.py") ==
         (root / "scripts/mobile/android_native_cache.py").read_bytes(),
         "Reviewed v1 native cache implementation must remain unchanged")
    module_spec = importlib.util.spec_from_file_location(
        "original_android_native_cache", root / "scripts/mobile/android_native_cache.py")
    cache = importlib.util.module_from_spec(module_spec)
    module_spec.loader.exec_module(cache)
    environment = {**os.environ, "RUSTUP_TOOLCHAIN": "1.95.0"}
    lock_fd = os.open(build / "build.lock", os.O_RDWR | getattr(os, "O_NOFOLLOW", 0))
    try:
        s = os.fstat(lock_fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid(), "Original native lock required")
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        records = {}
        for abi in sorted(cache.TARGETS):
            commands = cache.native_commands(root, build, ndk, abi)
            old_key = signature(cache, before, build, ndk, environment, commands)
            new_key = signature(cache, after, build, ndk, environment, commands)
            need(new_key == cache.input_signature(root, build, ndk, environment, commands),
                 "Current native signature differs from committed source")
            records[abi] = original_record(cache, build, abi, args.target_source, old_key, new_key)
        plan = {"kind": KIND, "version": 1, "fromSource": BASELINE,
                "targetSource": args.target_source, "sourceRoot": str(root),
                "buildDirectory": str(build), "ndk": str(ndk), "changes": changes,
                "abis": {abi: {key: record[key] for key in
                              ("oldKey", "newKey", "oldRecordSha256", "outputs")}
                         for abi, record in records.items()}}
        encoded = json.dumps(plan, sort_keys=True, separators=(",", ":")).encode()
        plan_hash = sha(encoded)
        for record in records.values():
            if record["adopted"]:
                need(record["currentProvenance"]["planSha256"] == plan_hash,
                     "Existing transition plan changed")
        if args.apply:
            need(args.expected_plan == plan_hash, "Apply requires the exact reviewed plan")
            directory_path = build / "compiled-inputs-v1/browser-transitions-v1"
            directory(directory_path)
            exclusive(directory_path / ("plan-" + plan_hash + ".json"), encoded)
            # Preserve all original records before changing the first key.
            for record in records.values():
                exclusive(directory_path / (record["oldRecordSha256"] + ".json"),
                          record["originalRaw"])
            for abi, record in records.items():
                need(git(root, "rev-parse", "HEAD").decode().strip() == args.target_source and
                     private_read(cache.cache_file(build, abi)) == record["currentRaw"],
                     "Original source or cache record changed during transition")
                need(not git(root, "status", "--porcelain", "--untracked-files=no").strip() and
                     cache.input_signature(root, build, ndk, environment,
                                           cache.native_commands(root, build, ndk, abi)) == record["newKey"],
                     "Compiler inputs changed during transition")
                if not record["adopted"]:
                    cache.store_cache(build, abi, record["newKey"], {
                        "kind": KIND, "sourceCommit": BASELINE,
                        "admittedSource": args.target_source,
                        "previousRecordSha256": record["oldRecordSha256"],
                        "planSha256": plan_hash,
                    })
                need(cache.load_cache(build, abi, record["newKey"]),
                     "Ordinary native cache verification failed after transition")
        print(json.dumps({"applied": args.apply, "planSha256": plan_hash,
                          "source": args.target_source, "baseline": BASELINE,
                          "abis": sorted(records), "changedBrowserInputs": [v["path"] for v in changes],
                          "originalCompilationProvenanceRetained": True,
                          "releaseAcceptanceGranted": False}))
    finally:
        os.close(lock_fd)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
