#!/usr/bin/env python3
"""Activate an accepted Dev harness in an original profile-owned generation.

Never writes a signed app, shared dependency, or the stock codex command.
Draft artifacts use the product's owner-bound reader validation lease instead.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import tempfile

def sha(path):
    value=hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda:stream.read(1024*1024),b""): value.update(block)
    return value.hexdigest()

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--artifacts",type=Path,required=True)
    parser.add_argument("--profile",type=Path,required=True)
    options=parser.parse_args()
    artifacts=options.artifacts.resolve(strict=True)
    profile=options.profile.resolve(strict=True)
    pipelines=Path.home()/".aglit-ai/pipelines"
    if not artifacts.is_relative_to(pipelines.resolve()) or not profile.is_dir():
        raise RuntimeError("Original owned pipeline artifacts and an existing profile required")
    receipt_file=artifacts/"receipt.json"
    if receipt_file.is_symlink() or not receipt_file.is_file() or receipt_file.stat().st_size>65536:
        raise RuntimeError("Original native receipt required")
    receipt=json.loads(receipt_file.read_text())
    root=Path(__file__).resolve().parents[2]
    release=json.loads((root/"packages/runtime-api/provider/codex-release.json").read_text())
    target={"Darwin":"darwin","Windows":"win32"}.get(platform.system())
    arch={"arm64":"arm64","aarch64":"arm64","AMD64":"x64","x86_64":"x64"}.get(platform.machine())
    if receipt.get("version")!=1 or receipt.get("nativeMemoryProtocol")!=1 or receipt.get("nativeMemoryWorkflow")!=2 or receipt.get("distribution")!="development" or receipt.get("verifiedRetrieval") is not True or receipt.get("revision")!=release["revision"] or receipt.get("codexVersion")!=release["version"] or receipt.get("platform")!=target or receipt.get("arch")!=arch:
        raise RuntimeError("Real native retrieval proof and the pinned Dev artifact are required")
    generation=receipt.get("generation","")
    source=receipt.get("sourceCommit","")
    if len(generation)!=24 or len(source)!=40 or any(c not in "0123456789abcdef" for c in generation+source):
        raise RuntimeError("Canonical native source generation required")
    names=["codex","aglit-codex-memory-backend","aglit-codex"]
    for name in names:
        item=receipt["binaries"][name]
        file=artifacts/(name+(".exe" if target=="win32" else ""))
        if item.get("file")!=file.name or file.is_symlink() or not file.is_file() or file.stat().st_size!=item.get("bytes") or sha(file)!=item.get("sha256"):
            raise RuntimeError("Owned native artifact changed")
    slot=profile/"native-codex-memory-harness"
    slot.mkdir(mode=0o700,exist_ok=True)
    if slot.is_symlink() or slot.resolve()!=slot: raise RuntimeError("Original profile-owned native slot required")
    destination=slot/generation
    if destination.exists():
        if destination.is_symlink() or not (destination/"receipt.json").is_file() or sha(destination/"receipt.json")!=sha(receipt_file):
            raise RuntimeError("Preserve the existing native generation")
        for name in names:
            file=destination/receipt["binaries"][name]["file"]
            if file.is_symlink() or sha(file)!=receipt["binaries"][name]["sha256"]: raise RuntimeError("Preserve changed native generation")
    else:
        staging=Path(tempfile.mkdtemp(prefix=".native-memory-",dir=slot))
        try:
            for name in names:
                filename=receipt["binaries"][name]["file"]
                if name=="aglit-codex":
                    os.link(staging/receipt["binaries"]["codex"]["file"],staging/filename)
                else:
                    shutil.copy2(artifacts/filename,staging/filename)
                if sha(staging/filename)!=receipt["binaries"][name]["sha256"]: raise RuntimeError("Native copy changed")
            shutil.copy2(receipt_file,staging/"receipt.json")
            staging.rename(destination)
        finally:
            # Only this invocation's newly generated directory can be removed.
            if staging.exists() and staging.resolve().is_relative_to(slot.resolve()) and staging.name.startswith(".native-memory-"):
                shutil.rmtree(staging)
    temporary=slot/("current."+str(os.getpid())+".tmp")
    with temporary.open("x") as stream:
        json.dump({"version":1,"generation":generation,"sourceCommit":source},stream)
    os.replace(temporary,slot/"current.json")
    print("Activated source:",source)
    print("Standalone CLI:",destination/receipt["binaries"]["aglit-codex"]["file"])

if __name__=="__main__":main()
