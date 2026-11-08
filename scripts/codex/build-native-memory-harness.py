#!/usr/bin/env python3
"""Build the owned native Codex memory harness beside stock Codex.

The output directory must not exist. No installed binary, user config, memory
database, or running session is replaced. Package this output at
the original profile-owned native artifact slot after real retrieval verification.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import runpy
import re
import shutil
import subprocess
import tempfile

def run(*args, cwd=None, env=None):
    subprocess.run(args, cwd=cwd, env=env, check=True)

def digest(path):
    value=hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024*1024), b""):
            value.update(block)
    return value.hexdigest()

def normalized_workspace_lock(original, version):
    # Official release commits can retain 0.0.0 workspace versions in Cargo.lock.
    # Cargo updates only source-less workspace entries to the pinned release.
    sections=original.decode().split("[[package]]")
    for index,section in enumerate(sections[1:],1):
        if re.search(r'^source\s*=',section,re.M): continue
        sections[index]=re.sub(r'^version = "0\.0\.0"$',
            'version = "'+version+'"',section,flags=re.M)
    return "[[package]]".join(sections).encode()

def write_source_receipt(marker, value):
    # Publish complete source custody before optional cache-freshness work.
    # A crash must not strand an otherwise fully applied patch without a receipt.
    receipts=marker.parent.parent/'source-receipts'
    receipts.mkdir(exist_ok=True)
    fd,name=tempfile.mkstemp(prefix='source-receipt-',suffix='.json',dir=receipts)
    temporary=Path(name)
    try:
        with os.fdopen(fd,'w',encoding='utf-8',newline='\n') as stream:
            json.dump(value,stream,sort_keys=True)
            stream.flush();os.fsync(stream.fileno())
        os.replace(temporary,marker)
    finally:
        if temporary.exists():temporary.unlink()

def preview_patched_sources(upstream,root,generated,legacy_encoding=None):
    # Execute the exact current patch against immutable HEAD blobs in memory.
    # Never reset/write the actual checkout or absorb a merely similar patch.
    module=runpy.run_path(str(root/'scripts/codex/patch-native-memories.py'))
    captured={}
    original_read=Path.read_text
    original_exists=Path.exists
    original_mkdir=Path.mkdir
    original_write=Path.write_text
    def relative(value):
        try:return value.relative_to(upstream).as_posix()
        except ValueError:return None
    def read(value,*args,**kwargs):
        name=relative(value)
        if name is None:
            if legacy_encoding is not None:return value.read_bytes().decode(legacy_encoding).replace('\r\n','\n').replace('\r','\n')
            return original_read(value,*args,**kwargs)
        return subprocess.check_output(['git','-C',str(upstream),'show','HEAD:'+name]).decode(legacy_encoding or 'utf-8').replace('\r\n','\n').replace('\r','\n')
    def exists(value):
        if relative(value) in generated:return False
        return original_exists(value)
    def mkdir(value,*args,**kwargs):
        if relative(value) is not None:return None
        raise RuntimeError('Unexpected native projection directory')
    def write(value,text,*args,**kwargs):
        name=relative(value)
        if name is None:raise RuntimeError('Unexpected native projection write')
        captured[name]=text.encode('utf-8')
        return len(text)
    apply=module['apply']
    apply.__globals__['write_utf8_lf']=write
    try:
        Path.read_text=read;Path.exists=exists;Path.mkdir=mkdir;Path.write_text=write
        apply(upstream,root)
    finally:
        Path.read_text=original_read;Path.exists=original_exists
        Path.mkdir=original_mkdir;Path.write_text=original_write
    return captured

def recover_interrupted_source(upstream,root,generated,marker,release,source_hashes):
    if marker.exists() or marker.is_symlink():raise RuntimeError('Preserve existing native source receipt')
    receipts=upstream.parent/'source-receipts'
    prior=[]
    if receipts.is_dir() and not receipts.is_symlink():
        candidates=list(receipts.iterdir())
        if len(candidates)>128:raise RuntimeError('Preserve native source receipt archive')
        for file in candidates:
            if not file.is_file() or file.is_symlink() or file.stat().st_size>8192:continue
            try:value=json.loads(file.read_text())
            except (ValueError,UnicodeError):continue
            if value.get('revision')==release['revision'] and re.fullmatch('[a-f0-9]{64}',str(value.get('patchSha256',''))):prior.append(file.name)
    if not prior:raise RuntimeError('Original interrupted-refresh source archive required')
    expected=preview_patched_sources(upstream,root,generated)
    original_lock=subprocess.check_output(['git','-C',str(upstream),'show','HEAD:codex-rs/Cargo.lock'])
    expected['codex-rs/Cargo.lock']=normalized_workspace_lock(original_lock,release['version'])
    canonical=expected
    legacy=False
    def matches(projection):
        return all((upstream/name).is_file() and not (upstream/name).is_symlink()
            and (upstream/name).read_bytes()==data for name,data in projection.items())
    if not matches(expected):
        # Python's former Windows locale default misdecoded untouched UTF8 stock
        # comments. Admit ONLY the complete independently reproduced old patch.
        expected=preview_patched_sources(upstream,root,generated,'cp1252')
        expected['codex-rs/Cargo.lock']=canonical['codex-rs/Cargo.lock']
        if set(expected)!=set(canonical) or not matches(expected):
            raise RuntimeError('Interrupted native source differs from exact canonical/legacy-locale patch; preserve it')
        legacy=True
    expected_changed=set()
    for name,data in expected.items():
        file=upstream/name
        if name not in generated:
            original=subprocess.check_output(['git','-C',str(upstream),'show','HEAD:'+name])
            if original!=data:expected_changed.add(name)
    changed=set(subprocess.check_output(['git','-C',str(upstream),'diff','--name-only','-z','--no-renames','HEAD'],text=True).strip('\0').split('\0'))
    changed.discard('')
    if changed!=expected_changed:raise RuntimeError('Interrupted native source has unrelated tracked changes; preserve it')
    raw=subprocess.check_output(['git','-C',str(upstream),'diff','--raw','-z','--no-renames','HEAD']).split(b'\0')
    for index in range(0,len(raw)-1,2):
        fields=raw[index].split()
        if len(fields)!=5 or fields[0][1:]!=fields[1] or fields[4]!=b'M':
            raise RuntimeError('Interrupted native source modes changed; preserve them')
    untracked=set(subprocess.check_output(['git','-C',str(upstream),'ls-files','--others','--exclude-standard','-z'],text=True).strip('\0').split('\0'))
    untracked.discard('')
    if untracked!=set(generated):raise RuntimeError('Interrupted native source has unrelated untracked files; preserve them')
    patch=subprocess.check_output(['git','-C',str(upstream),'diff','--binary','HEAD'])
    if legacy:
        # Preserve the exact diagnosed bytes and complete diff before correction.
        archive=Path(tempfile.mkdtemp(prefix='verified-legacy-locale-',dir=receipts))
        (archive/'original.patch').write_bytes(patch)
        for name,data in expected.items():
            if data!=canonical[name]:
                target=archive/name;target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes(data)
        (archive/'evidence.json').write_text(json.dumps({'version':1,'encoding':'cp1252',
            'originalPatchSha256':hashlib.sha256(patch).hexdigest(),
            'originalReceipts':sorted(prior)},sort_keys=True),encoding='utf-8')
        for name,data in canonical.items():
            if expected[name]!=data:(upstream/name).write_bytes(data)
        if not matches(canonical):raise RuntimeError('Canonical UTF8 recovery incomplete; preserve evidence')
        patch=subprocess.check_output(['git','-C',str(upstream),'diff','--binary','HEAD'])
    write_source_receipt(marker,{'revision':release['revision'],'sources':source_hashes,
        'patchSha256':hashlib.sha256(patch).hexdigest(),'recoveredInterruptedRefreshFrom':sorted(prior)})
    print('Verified exact interrupted native source refresh; original receipts and caches preserved')

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--upstream",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--jobs",type=int,default=2)
    parser.add_argument("--refresh-owned-source",action="store_true")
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
    sources=["scripts/codex/patch-native-memories.py","scripts/codex/native-memory-backend.rs","scripts/codex/native-memory-reader.rs","scripts/codex/native-memory-service.rs","scripts/codex/native-memory-cli.rs","scripts/codex/native-memory-idle.rs"]
    source_metadata=root/"source.json"
    if source_metadata.is_file():
        source_commit=json.loads(source_metadata.read_text()).get("sourceCommit", "")
    else:
        source_commit=subprocess.check_output(["git","-C",str(root),"rev-parse","HEAD"],text=True).strip()
        run("git","-C",str(root),"diff","--quiet",source_commit,"--",*sources,"scripts/codex/build-native-memory-harness.py")
    if len(source_commit)!=40 or any(c not in "0123456789abcdef" for c in source_commit):
        raise RuntimeError("Canonical native memory source commit required")
    source_hashes={name:digest(root/name) for name in sources}
    marker=upstream/".aglit-native-memory-source.json"
    generated={"codex-rs/core/src/tools/handlers/aglit_memories.rs":root/sources[1],
        "codex-rs/ext/memories/src/bin/aglit-codex-memory-backend.rs":root/sources[2],
        "codex-rs/ext/memories/src/aglit_backend.rs":root/sources[3],
        "codex-rs/cli/src/aglit_memories_cli.rs":root/sources[4],
        "codex-rs/memories/write/src/aglit_idle.rs":root/sources[5]}
    identical_source_stamps={}
    if dirty.strip():
        if not marker.exists() and not marker.is_symlink() and args.refresh_owned_source:
            recover_interrupted_source(upstream,root,generated,marker,release,source_hashes)
        if not marker.is_file() or marker.is_symlink() or marker.stat().st_size > 8192:
            raise RuntimeError("Preserve the dirty upstream checkout; original build receipt required")
        previous=json.loads(marker.read_text())
        patch=subprocess.check_output(["git","-C",str(upstream),"diff","--binary","HEAD"])
        untracked=subprocess.check_output(["git","-C",str(upstream),"ls-files","--others","--exclude-standard"],text=True).splitlines()
        original_lock=subprocess.check_output(["git","-C",str(upstream),"show","HEAD:codex-rs/Cargo.lock"])
        lock=upstream/"codex-rs/Cargo.lock"
        if lock.is_symlink() or not lock.is_file():
            raise RuntimeError("Preserve nonoriginal native workspace lock")
        normalized_lock=normalized_workspace_lock(original_lock,release["version"])
        # Admit legacy receipts only when the entire remaining patch still
        # matches and Cargo's exact deterministic workspace-version edit is all
        # that changed. Dependency URLs, hashes and versions remain pinned.
        patch_matches=previous.get("patchSha256")==hashlib.sha256(patch).hexdigest()
        lock_bytes=lock.read_bytes()
        equivalent_lock=lock_bytes.replace(b"\r\n",b"\n") if os.name=="nt" else lock_bytes
        if not patch_matches and equivalent_lock==normalized_lock:
            without_lock=subprocess.check_output(["git","-C",str(upstream),"diff","--binary","HEAD","--",".",":(exclude)codex-rs/Cargo.lock"])
            patch_matches=previous.get("patchSha256")==hashlib.sha256(without_lock).hexdigest()
        if previous.get("revision") != release["revision"] or not patch_matches or set(untracked)-set(generated)-{marker.name}:
            raise RuntimeError("Native source changed; preserve existing build and inspect the source receipt")
        legacy_generated_line_endings=False
        for name,source in generated.items():
            expected=previous.get("sources",{}).get(source.relative_to(root).as_posix())
            target=upstream/name
            if target.is_symlink(): raise RuntimeError("Preserve symbolic generated native source")
            if expected is None:
                if target.exists(): raise RuntimeError("Preserve unexpected generated native source")
            elif not target.is_file() or target.is_symlink():
                raise RuntimeError("Generated native source changed; preserve the existing build")
            elif digest(target)!=expected:
                raw=target.read_bytes()
                if os.name!="nt" or b"\r\n" not in raw or hashlib.sha256(raw.replace(b"\r\n",b"\n")).hexdigest()!=expected:
                    raise RuntimeError("Generated native source changed; preserve the existing build")
                legacy_generated_line_endings=True
        if previous.get("sources") != source_hashes or legacy_generated_line_endings:
            if not args.refresh_owned_source:
                raise RuntimeError("New source requires --refresh-owned-source after the previous native writer closes")
            changed=subprocess.check_output(["git","-C",str(upstream),"diff","--name-only","HEAD"],text=True).splitlines()
            admitted={"codex-rs/Cargo.lock","codex-rs/core/src/tools/handlers/dynamic.rs","codex-rs/core/src/tools/handlers/extension_tools.rs",
                "codex-rs/ext/memories/src/lib.rs","codex-rs/ext/memories/src/local.rs",
                "codex-rs/ext/memories/src/tools/search.rs","codex-rs/features/src/lib.rs",
                "codex-rs/config/src/types.rs","codex-rs/core/src/lib.rs","codex-rs/cli/src/main.rs",
                "codex-rs/core/src/session/session.rs","codex-rs/core/src/tools/registry.rs",
                "codex-rs/core/src/tools/spec_plan.rs","codex-rs/ext/memories/src/extension.rs",
                "codex-rs/rollout/src/lib.rs",
                "codex-rs/memories/write/src/lib.rs","codex-rs/memories/write/src/runtime.rs",
                "codex-rs/memories/write/src/phase1.rs","codex-rs/memories/write/src/phase2.rs",
                "codex-rs/memories/write/src/storage.rs",
                "codex-rs/state/src/runtime/memories.rs",
                "codex-rs/app-server-protocol/src/protocol/v2/memory.rs",
                "codex-rs/app-server-protocol/src/protocol/common.rs",
                "codex-rs/app-server/src/message_processor.rs",
                "codex-rs/app-server/src/request_processors/memory_status.rs"}
            if set(changed)-admitted: raise RuntimeError("Preserve native source outside the owned patch")
            receipts=upstream.parent/"source-receipts";receipts.mkdir(exist_ok=True)
            archived=receipts/(previous["patchSha256"][:24]+".json")
            if not archived.exists(): archived.write_text(json.dumps(previous,indent=2)+"\n")
            # Preserve build-cache freshness only for byte-identical owned code.
            # This never touches native history, databases or compiler outputs.
            for name in set(changed)|set(generated):
                source_path=upstream/name
                if source_path.is_file() and not source_path.is_symlink():
                    stamp=source_path.stat()
                    identical_source_stamps[name]=(digest(source_path),stamp.st_atime_ns,stamp.st_mtime_ns)
            # Restore only hash-verified files authored by this patch, never a
            # checkout reset, another writer's source, or dependency/build caches.
            for name in changed:
                original=subprocess.check_output(["git","-C",str(upstream),"show","HEAD:"+name])
                (upstream/name).write_bytes(original)
            for name in generated:
                target=upstream/name
                if target.exists(): target.unlink()
            marker.unlink()
    if not marker.exists():
        runpy.run_path(str(root/"scripts/codex/patch-native-memories.py"))["apply"](upstream,root)
        for name,source in generated.items():
            target=upstream/name
            if not target.is_file() or target.is_symlink():
                raise RuntimeError("Preserve unexpected generated native source")
            raw=target.read_bytes()
            canonical=source.read_bytes()
            if raw!=canonical:
                if os.name!="nt" or raw.replace(b"\r\n",b"\n")!=canonical:
                    raise RuntimeError("Generated native source differs from canonical input")
                target.write_bytes(canonical)
        original_lock=subprocess.check_output(["git","-C",str(upstream),"show","HEAD:codex-rs/Cargo.lock"])
        lock=upstream/"codex-rs/Cargo.lock"
        if lock.is_symlink() or not lock.is_file():
            raise RuntimeError("Preserve unexpected native workspace lock")
        raw=lock.read_bytes()
        if (raw.replace(b"\r\n",b"\n") if os.name=="nt" else raw)!=original_lock:
            raise RuntimeError("Preserve unexpected native workspace lock")
        lock.write_bytes(normalized_workspace_lock(original_lock,release["version"]))
        patch=subprocess.check_output(["git","-C",str(upstream),"diff","--binary","HEAD"])
        write_source_receipt(marker,{"revision":release["revision"],"sources":source_hashes,
            "patchSha256":hashlib.sha256(patch).hexdigest()})
        for name,(previous_digest,accessed,modified) in identical_source_stamps.items():
            source_path=upstream/name
            if source_path.is_file() and not source_path.is_symlink() and digest(source_path)==previous_digest:
                try:
                    if os.utime in os.supports_follow_symlinks:
                        os.utime(source_path,ns=(accessed,modified),follow_symlinks=False)
                    else:
                        # Exact nonsymlink/hash checks and the sole source lease
                        # precede this portable Windows timestamp operation.
                        os.utime(source_path,ns=(accessed,modified))
                except (OSError,NotImplementedError):
                    # Optional freshness must never strand valid source custody.
                    # Cargo safely recompiles the unchanged source instead.
                    pass
    native_platform={"Darwin":"darwin","Windows":"win32"}.get(platform.system())
    arch={"arm64":"arm64","aarch64":"arm64","AMD64":"x64","x86_64":"x64"}.get(platform.machine())
    if not native_platform or not arch: raise RuntimeError("Native memory harness currently targets Windows and macOS")
    suffix=".exe" if native_platform=="win32" else ""
    env={**os.environ,"CARGO_BUILD_JOBS":str(args.jobs),"CARGO_NET_GIT_FETCH_WITH_CLI":"true","CARGO_PROFILE_RELEASE_DEBUG":"0","CARGO_TARGET_DIR":str(upstream/"codex-rs/target")}
    workspace=upstream/"codex-rs"
    # One target selection shares Core's feature graph instead of rebuilding it
    # a second time for the readonly helper. Both binaries must complete before
    # this generation is published; the helper still calls only its fixed API.
    run("cargo","build","--release","-p","codex-cli","-p","codex-memories-extension",
        "--bin","codex","--bin","aglit-codex-memory-backend",cwd=workspace,env=env)
    # Only completed binaries are published. Output is a new directory, so
    # in-flight invocations and existing stock executables are untouched.
    binaries={name:workspace/"target/release"/(name+suffix) for name in ["codex","aglit-codex-memory-backend"]}
    for source in binaries.values():
        if not source.is_file(): raise RuntimeError("Native harness build did not produce expected binaries")
    if source_hashes!={name:digest(root/name) for name in sources}:
        raise RuntimeError("Native source changed while building; preserve the build for inspection")
    output.mkdir(parents=True)
    binaries["aglit-codex"]=binaries["codex"]
    receipts={}
    for name,source in binaries.items():
        target=output/(name+suffix)
        # Both entry names are immutable files in this one new generation.
        # Link the alias to its copied binary rather than duplicate 320 MiB.
        if name=="aglit-codex": os.link(output/("codex"+suffix),target)
        else: shutil.copy2(source,target)
        receipts[name]={"file":target.name,"sha256":digest(target),"bytes":target.stat().st_size}
    sources=["scripts/codex/patch-native-memories.py","scripts/codex/native-memory-backend.rs","scripts/codex/native-memory-reader.rs","scripts/codex/native-memory-service.rs","scripts/codex/native-memory-cli.rs","scripts/codex/native-memory-idle.rs"]
    receipt={"version":1,"nativeMemoryProtocol":1,"nativeMemoryWorkflow":2,"distribution":"development","sourceCommit":source_commit,
        "codexVersion":release["version"],"revision":release["revision"],
        "platform":native_platform,"arch":arch,"binaries":receipts,
        "sources":{name:digest(root/name) for name in sources},"verifiedRetrieval":False}
    receipt["generation"]=hashlib.sha256(json.dumps(receipt,sort_keys=True,separators=(",",":")).encode()).hexdigest()[:24]
    (output/"receipt.json").write_text(json.dumps(receipt,indent=2)+"\n")
    print("Built native memory harness; retrieval verification and packaging remain required:",output)

if __name__=="__main__": main()
