"""Prepare the Android Codex manifest: pagable's 32-bit layout assertion and the release profile."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import os
import tarfile
import subprocess
import re

CHECKSUMS = {
    "0.4.1": "3658968938a4d1eaa1987e69dcd84b01fb067c5b3416dccc8d71373b6ded6821",
    "0.4.2": "f2b6c3024f51bd32fc2fbadedb27783151515348f24cdf2e0ad83270b844f449",
}
ANCHOR = '#[cfg(target_pointer_width = "32")]\nstatic_assertions::assert_eq_size!(PagableArcInner<[usize; 4]>, [usize; 12]);'
REPLACEMENT = '''// Android ARM's mutex layout makes this structure ten words, not twelve.
#[cfg(all(target_pointer_width = "32", target_os = "android", target_arch = "arm"))]
static_assertions::assert_eq_size!(PagableArcInner<[usize; 4]>, [usize; 10]);
#[cfg(all(target_pointer_width = "32", not(all(target_os = "android", target_arch = "arm"))))]
static_assertions::assert_eq_size!(PagableArcInner<[usize; 4]>, [usize; 12]);'''


# Android ships every ABI's engine in one bundle. Whole-graph optimization
# roughly halves the linked JNI library; thin LTO keeps peak compiler memory
# within the 16 GB builders. Unwinding stays enabled: memory requests and
# tokio tasks contain Rust panics before they reach the JNI boundary.
PROFILE_ANCHOR = '[profile.release]\nopt-level = "s"\ndebug = 0\n'
PROFILE_RELEASE = PROFILE_ANCHOR + 'lto = "thin"\ncodegen-units = 1\n'


def selected_version(crate: Path):
    packages = re.findall(r"^\[\[package\]\]\s*\n(.*?)(?=^\[\[|\Z)",
                          (crate / "Cargo.lock").read_text(), re.M | re.S)
    matching = [entry for entry in packages if re.search(r'^name = "pagable"$', entry, re.M)]
    if len(matching) != 1:
        raise SystemExit("Exactly one resolved pagable package required")
    version = re.search(r'^version = "([^"]+)"$', matching[0], re.M)
    if not version or version.group(1) not in CHECKSUMS:
        raise SystemExit("Unsupported resolved pagable version")
    version = version.group(1)
    checksum = re.search(r'^checksum = "([^"]+)"$', matching[0], re.M)
    source = re.search(r'^source = "([^"]+)"$', matching[0], re.M)
    if checksum and checksum.group(1) != CHECKSUMS[version]:
        raise SystemExit("Pinned pagable checksum changed")
    if source and (source.group(1) != "registry+https://github.com/rust-lang/crates.io-index" or
                   not checksum or checksum.group(1) != CHECKSUMS[version]):
        raise SystemExit("Pinned pagable resolution changed")
    return version


def prepare(crate: Path, build: Path, target: str, manifest: str):
    if manifest.count(PROFILE_ANCHOR) != 1:
        raise SystemExit("Pinned mobile release profile changed")
    manifest = manifest.replace(PROFILE_ANCHOR, PROFILE_RELEASE)
    version = selected_version(crate)
    package = "pagable-" + version
    cache = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry/cache"
    def archives():
        return [p for p in cache.glob("*/" + package + ".crate")
                if hashlib.sha256(p.read_bytes()).hexdigest() == CHECKSUMS[version]]
    manifest_file = crate / "Cargo.toml"
    available = archives()
    if not available:
        manifest_file.write_text(manifest)
        subprocess.run(["cargo", "fetch", "--target", target], cwd=crate, check=True)
        available = archives()
    if not available:
        raise SystemExit("Pinned pagable archive unavailable")
    destination = build / "pagable-android" / package
    with tarfile.open(available[0]) as archive:
        members = archive.getmembers()
        for member in members:
            name = PurePosixPath(member.name)
            if (name.is_absolute() or ".." in name.parts or not name.parts or
                    name.parts[0] != package or
                    not (member.isfile() or member.isdir())):
                raise SystemExit("Unexpected pinned pagable archive member")
            target_path = destination.parent.joinpath(*name.parts)
            if any(parent.is_symlink() for parent in [target_path, *target_path.parents]):
                raise SystemExit("Pagable patch destination contains a symlink")
        # Revalidate every byte against the pinned archive, but do not rewrite
        # unchanged patched sources: their mtimes drive Cargo's dependency graph.
        patched = False
        for member in members:
            target_path = destination.parent.joinpath(*PurePosixPath(member.name).parts)
            if member.isdir():
                target_path.mkdir(parents=True, exist_ok=True)
                target_path.chmod(member.mode & 0o777)
                continue
            content = archive.extractfile(member).read()
            if member.name == package + "/src/pagable_arc.rs":
                original = content.decode()
                if original.count(ANCHOR) != 1:
                    raise SystemExit("Pinned pagable layout assertion changed")
                content = original.replace(ANCHOR, REPLACEMENT).encode()
                patched = True
            if not target_path.is_file() or target_path.read_bytes() != content:
                target_path.parent.mkdir(parents=True, exist_ok=True)
                target_path.write_bytes(content)
            target_path.chmod(member.mode & 0o777)
        if not patched:
            raise SystemExit("Pinned pagable layout source unavailable")
    marker = "[patch.crates-io]\n"
    if manifest.count(marker) != 1:
        raise SystemExit("Pinned Codex dependency patch table changed")
    patch = "pagable = { path = " + json.dumps(str(destination)) + " }\n"
    if patch in manifest:
        raise SystemExit("Repeated pagable dependency patch")
    generated = manifest.replace(marker, marker + patch)
    if not manifest_file.is_file() or manifest_file.read_text() != generated:
        manifest_file.write_text(generated)
