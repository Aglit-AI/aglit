"""Keep pagable's layout assertion accurate for 32-bit Android targets."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import os
import tarfile
import subprocess

CHECKSUM = "3658968938a4d1eaa1987e69dcd84b01fb067c5b3416dccc8d71373b6ded6821"
ANCHOR = '#[cfg(target_pointer_width = "32")]\nstatic_assertions::assert_eq_size!(PagableArcInner<[usize; 4]>, [usize; 12]);'
REPLACEMENT = '''// Android ARM's mutex layout makes this structure ten words, not twelve.
#[cfg(all(target_pointer_width = "32", target_os = "android", target_arch = "arm"))]
static_assertions::assert_eq_size!(PagableArcInner<[usize; 4]>, [usize; 10]);
#[cfg(all(target_pointer_width = "32", not(all(target_os = "android", target_arch = "arm"))))]
static_assertions::assert_eq_size!(PagableArcInner<[usize; 4]>, [usize; 12]);'''


def prepare(crate: Path, build: Path, target: str):
    cache = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry/cache"
    def archives():
        return [p for p in cache.glob("*/pagable-0.4.1.crate")
                if hashlib.sha256(p.read_bytes()).hexdigest() == CHECKSUM]
    available = archives()
    if not available:
        subprocess.run(["cargo", "fetch", "--target", target], cwd=crate, check=True)
        available = archives()
    if not available:
        raise SystemExit("Pinned pagable archive unavailable")
    destination = build / "pagable-android" / "pagable-0.4.1"
    with tarfile.open(available[0]) as archive:
        members = archive.getmembers()
        for member in members:
            name = PurePosixPath(member.name)
            if (name.is_absolute() or ".." in name.parts or not name.parts or
                    name.parts[0] != "pagable-0.4.1" or
                    not (member.isfile() or member.isdir())):
                raise SystemExit("Unexpected pinned pagable archive member")
            target_path = destination.parent.joinpath(*name.parts)
            if any(parent.is_symlink() for parent in [target_path, *target_path.parents]):
                raise SystemExit("Pagable patch destination contains a symlink")
        # The complete archive hash and all member types/paths are checked above.
        # Avoid the newer filter argument: Apple's build Python is still 3.9.
        archive.extractall(destination.parent, members=members)
    source = destination
    original = (source / "src/pagable_arc.rs").read_text()
    if original.count(ANCHOR) != 1:
        raise SystemExit("Pinned pagable layout assertion changed")
    (destination / "src/pagable_arc.rs").write_text(original.replace(ANCHOR, REPLACEMENT))
    manifest = crate / "Cargo.toml"
    text = manifest.read_text()
    marker = "[patch.crates-io]\n"
    if text.count(marker) != 1:
        raise SystemExit("Pinned Codex dependency patch table changed")
    patch = "pagable = { path = " + json.dumps(str(destination)) + " }\n"
    if text.count(patch) > 1:
        raise SystemExit("Repeated pagable dependency patch")
    text = text.replace(patch, "")
    manifest.write_text(text.replace(marker, marker + patch))
