#!/usr/bin/env python3
"""Build the owned native Codex memory harness beside stock Codex.

The output directory must not exist. No installed binary, user config, memory
database, or running session is replaced. Package this output at
@openai/codex/aglit-native/<platform>-<arch>/ after native retrieval verification.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import runpy
import shutil
import subprocess

def run(*args, cwd=None, env=None):
    subprocess.run(args, cwd=cwd, env=env, check=True)

def digest(path):
    value=hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024*1024), b""):
            value.update(block)
    return value.hexdigest()

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--upstream",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--jobs",type=int,default=2)
    args=parser.parse_args()
    root=Path(__file__).resolve().parents[2]
    release=json.loads((root/"packages/runtime-api/provider/codex-release.json").read_text())
    upstream=args.upstream.resolve()
    output=args.output.resolve()
    if output.exists(): raise RuntimeError("Preserve the existing native harness output")
    if not 1 <= args.jobs <= 8: raise RuntimeError("Bounded native build jobs required")
    if not upstream.exists():
        upstream.mkdir(parents=True)
        run("git","init",str(upstream))
        run("git","-C",str(upstream),"remote","add","origin","https://github.com/openai/codex.git")
        run("git","-C",str(upstream),"fetch","--depth=1","origin",release["revision"])
        run("git","-C",str(upstream),"checkout","--detach","FETCH_HEAD")
    head=subprocess.check_output(["git","-C",str(upstream),"rev-parse","HEAD"],text=True).strip()
    dirty=subprocess.check_output(["git","-C",str(upstream),"status","--porcelain"],text=True)
    if head != release["revision"]:
        raise RuntimeError("Use the pinned upstream revision; preserve existing builds")
    sources=["scripts/codex/patch-native-memories.py","scripts/codex/native-memory-backend.rs","scripts/codex/native-memory-reader.rs"]
    source_hashes={name:digest(root/name) for name in sources}
    marker=upstream/".aglit-native-memory-source.json"
    generated={"codex-rs/core/src/tools/handlers/aglit_memories.rs":root/sources[1],
        "codex-rs/ext/memories/src/bin/aglit-codex-memory-backend.rs":root/sources[2]}
    if dirty.strip():
        if not marker.is_file() or marker.is_symlink() or marker.stat().st_size > 4096:
            raise RuntimeError("Preserve the dirty upstream checkout; original build receipt required")
        previous=json.loads(marker.read_text())
        patch=subprocess.check_output(["git","-C",str(upstream),"diff","--binary","HEAD"])
        untracked=subprocess.check_output(["git","-C",str(upstream),"ls-files","--others","--exclude-standard"],text=True).splitlines()
        if previous.get("revision") != release["revision"] or previous.get("sources") != source_hashes or previous.get("patchSha256") != hashlib.sha256(patch).hexdigest() or set(untracked)-set(generated)-{marker.name}:
            raise RuntimeError("Native source changed; preserve existing build and inspect the source receipt")
        if any(not (upstream/name).is_file() or digest(upstream/name)!=digest(source) for name,source in generated.items()):
            raise RuntimeError("Generated native source changed; preserve the existing build")
    else:
        runpy.run_path(str(root/"scripts/codex/patch-native-memories.py"))["apply"](upstream,root)
        patch=subprocess.check_output(["git","-C",str(upstream),"diff","--binary","HEAD"])
        marker.write_text(json.dumps({"revision":release["revision"],"sources":source_hashes,
            "patchSha256":hashlib.sha256(patch).hexdigest()}))
    native_platform={"Darwin":"darwin","Windows":"win32"}.get(platform.system())
    arch={"arm64":"arm64","aarch64":"arm64","AMD64":"x64","x86_64":"x64"}.get(platform.machine())
    if not native_platform or not arch: raise RuntimeError("Native memory harness currently targets Windows and macOS")
    suffix=".exe" if native_platform=="win32" else ""
    env={**os.environ,"CARGO_BUILD_JOBS":str(args.jobs),"CARGO_NET_GIT_FETCH_WITH_CLI":"true","CARGO_PROFILE_RELEASE_DEBUG":"0","CARGO_TARGET_DIR":str(upstream/"codex-rs/target")}
    workspace=upstream/"codex-rs"
    run("cargo","build","--release","-p","codex-cli","--bin","codex",cwd=workspace,env=env)
    run("cargo","build","--release","-p","codex-memories-extension","--bin","aglit-codex-memory-backend",cwd=workspace,env=env)
    # Only completed binaries are published. Output is a new directory, so
    # in-flight invocations and existing stock executables are untouched.
    binaries={name:workspace/"target/release"/(name+suffix) for name in ["codex","aglit-codex-memory-backend"]}
    for source in binaries.values():
        if not source.is_file(): raise RuntimeError("Native harness build did not produce expected binaries")
    output.mkdir(parents=True)
    receipts={}
    for name,source in binaries.items():
        target=output/(name+suffix)
        shutil.copy2(source,target)
        receipts[name]={"file":target.name,"sha256":digest(target),"bytes":target.stat().st_size}
    sources=["scripts/codex/patch-native-memories.py","scripts/codex/native-memory-backend.rs","scripts/codex/native-memory-reader.rs"]
    receipt={"version":1,"nativeMemoryProtocol":1,"codexVersion":release["version"],"revision":release["revision"],
        "platform":native_platform,"arch":arch,"binaries":receipts,
        "sources":{name:digest(root/name) for name in sources},"verifiedRetrieval":False}
    (output/"receipt.json").write_text(json.dumps(receipt,indent=2)+"\n")
    print("Built native memory harness; retrieval verification and packaging remain required:",output)

if __name__=="__main__": main()
