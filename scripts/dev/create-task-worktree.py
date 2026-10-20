#!/usr/bin/env python3
"""Create a fresh task worktree with repo defaults before checking out files."""
import argparse
import ctypes
import fnmatch
import hashlib
import json
import math
import os
import re
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import time
import uuid

PROFILE = Path(__file__).with_name("task-worktree-profile.json")


def reuse_fresh_generated_inputs(repo, destination, head):
    """The creator owns this fresh checkout; only its fixed committed inputs change extents."""
    result = {"sharedFiles": 0, "sharedLogicalBytes": 0, "skippedFiles": 0}
    if sys.platform != "darwin":
        return {**result, "nativeCloningAvailable": False}
    clone = ctypes.CDLL(None, use_errno=True).clonefile
    clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]; clone.restype = ctypes.c_int
    suffixes = ["custom_web_google_" + tool + "/" + file
                for tool in ("sheets", "docs", "slides")
                for file in ("action-schemas.generated.json", "spec.openapi.json")]
    suffixes.append("generated/action-tool-types.ts")
    prefixes = ("default-workspace", "root-workspace", "aglit-workspace")
    deadline = time.monotonic() + 20
    def local_git(*args):
        p = subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(destination), *args],
                           capture_output=True, text=True, timeout=5,
                           env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_NO_REPLACE_OBJECTS": "1",
                                "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"})
        if p.returncode: raise ValueError("Local fresh-input metadata unavailable")
        return p.stdout.strip()
    def stamp(path):
        s = path.lstat()
        if (path.resolve() != path or not stat.S_ISREG(s.st_mode) or s.st_nlink != 1
                or s.st_uid != os.getuid() or s.st_mode & 0o022 or getattr(s, "st_flags", 0)):
            raise ValueError("Unknown fresh input custody")
        return (s.st_dev, s.st_ino, s.st_size, s.st_mode, s.st_uid, s.st_gid, s.st_mtime_ns, s.st_ctime_ns)
    def blob(path, enforce_budget=True):
        before = stamp(path); h = hashlib.sha1(("blob " + str(before[2]) + "\0").encode())
        with path.open("rb") as f:
            for block in iter(lambda: f.read(1048576), b""):
                if enforce_budget and time.monotonic() > deadline: raise ValueError("Fresh input reuse budget exhausted")
                h.update(block)
        if stamp(path) != before: raise ValueError("Fresh input changed during hashing")
        return h.hexdigest()
    def attrs(path):
        return subprocess.run(["/usr/bin/xattr", "-lx", str(path)], capture_output=True,
                              check=True, timeout=5).stdout
    index = Path(local_git("rev-parse", "--path-format=absolute", "--git-path", "index"))
    index_id = stamp(index)
    for prefix in prefixes:
        for suffix in suffixes:
            name = "packages/" + prefix + "/src/tools/" + suffix
            target = destination / name
            if not target.is_file(): continue
            temporary = target.with_name(".aglit-fresh-input-" + str(uuid.uuid4()))
            try:
                before = stamp(target)
                if not 0 < before[2] <= 100 * 1024**2: raise ValueError("Bounded generated input required")
                entry = local_git("ls-files", "--stage", "--", name).split()
                if len(entry) != 4 or entry[0] != "100644" or entry[2] != "0":
                    raise ValueError("Fresh input is not one committed stage")
                expected = local_git("rev-parse", head + ":" + name)
                if entry[1] != expected or blob(target) != expected:
                    raise ValueError("Fresh input differs from committed source")
                source = None
                for donor_prefix in prefixes:
                    candidate = repo / "packages" / donor_prefix / "src/tools" / suffix
                    if (candidate.is_file() and stamp(candidate)[0] == before[0]
                            and stamp(candidate)[2] == before[2] and blob(candidate) == expected):
                        source = candidate; break
                if source is None: raise ValueError("No identical local generated input")
                source_id = stamp(source); metadata = target.stat(); original_attrs = attrs(target)
                if attrs(source) != original_attrs: raise ValueError("Native input attributes differ")
                for file in (source, target):
                    acl = subprocess.run(["/bin/ls", "-le", str(file)], capture_output=True, check=True, timeout=5)
                    if len(acl.stdout.splitlines()) != 1: raise ValueError("Input ACL protected")
                if clone(os.fsencode(source), os.fsencode(temporary), 1): raise OSError("Native clone unavailable")
                os.chmod(temporary, stat.S_IMODE(metadata.st_mode))
                os.utime(temporary, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
                made = temporary.stat()
                if ((made.st_mode, made.st_uid, made.st_gid, made.st_mtime_ns) !=
                    (metadata.st_mode, metadata.st_uid, metadata.st_gid, metadata.st_mtime_ns)
                    or attrs(temporary) != original_attrs or blob(temporary) != expected
                    or stamp(source) != source_id or stamp(target) != before or stamp(index) != index_id
                    or index.with_name("index.lock").exists() or local_git("rev-parse", "HEAD") != head):
                    raise ValueError("Fresh input/source/index changed before sharing")
                with temporary.open("rb") as f: os.fsync(f.fileno())
                os.replace(temporary, target)
                fd = os.open(target.parent, os.O_RDONLY)
                try: os.fsync(fd)
                finally: os.close(fd)
                if blob(target, enforce_budget=False) != expected: raise RuntimeError("Fresh shared input readback failed")
                result["sharedFiles"] += 1; result["sharedLogicalBytes"] += before[2]
            except (ValueError, OSError, subprocess.SubprocessError):
                result["skippedFiles"] += 1
            finally:
                if temporary.exists(): temporary.unlink()
    return {**result, "nativeCloningAvailable": True}


def git(repo, *args, input=None):
    result = subprocess.run(
        ["git", "-C", str(repo), *args], input=input, text=True,
        capture_output=True, timeout=60,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return result.stdout.strip()


def relative_path(value):
    parts = PurePosixPath(value).parts
    if (not parts or value.startswith(("/", "-")) or
            any(part in {".", ".."} for part in value.split("/")) or
            any(char in value for char in "\\*?[]!\n\r\t")):
        raise ValueError("Include paths must be literal repository-relative paths: " + value)
    return value


def excluded(path, profile, with_media):
    if any(fnmatch.fnmatchcase(path, pattern) or
           (pattern.startswith("**/") and fnmatch.fnmatchcase(path, pattern[3:]))
           for pattern in profile["alwaysExcludes"]):
        return True
    return not with_media and any(
        path == prefix or path.startswith(prefix + "/")
        for prefix in profile["mediaExcludes"]
    )


def link_workspace_dependencies(destination, package_paths, profile):
    """Link only the explicitly selected packages' materialized workspace closure."""
    destination = Path(destination).resolve()
    packages = {}
    for pattern in profile["workspaceManifests"]:
        for manifest in sorted(destination.glob(pattern)):
            package_dir = manifest.parent
            if manifest.is_symlink() or package_dir.resolve() != package_dir:
                raise ValueError("Workspace manifests must be task-local regular files")
            data = json.loads(manifest.read_text())
            name = data.get("name")
            if not isinstance(name, str) or not re.fullmatch(r"(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*", name):
                raise ValueError("Invalid workspace package name")
            if name in packages:
                raise ValueError("Duplicate workspace package name: " + name)
            packages[name] = (package_dir, data)
    selected = []
    for value in package_paths:
        package_dir = destination / relative_path(value)
        matches = [name for name, (directory, _) in packages.items() if directory == package_dir]
        if len(matches) != 1:
            raise ValueError("Materialize the selected workspace package manifest: " + value)
        selected += matches
    pending = list(dict.fromkeys(selected))
    visited = set()
    links = []
    while pending:
        name = pending.pop(0)
        if name in visited:
            continue
        visited.add(name)
        directory, data = packages[name]
        for section in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
            for dependency, version in data.get(section, {}).items():
                if not isinstance(version, str) or not version.startswith("workspace:"):
                    continue
                if dependency not in packages:
                    raise ValueError("Materialize workspace dependency " + dependency + " required by " + name)
                # Alias/path workspace specifiers need package-manager resolution, not guessing.
                if version not in ("workspace:*", "workspace:^", "workspace:~"):
                    raise ValueError("Use filtered package-manager installation for " + dependency + " " + version)
                target = packages[dependency][0]
                link = directory / "node_modules" / dependency
                links.append((link, target))
                pending.append(dependency)
    # Preflight the complete closure before creating any directories or links.
    links = list(dict.fromkeys(links))
    for link, target in links:
        for parent in (link.parent, link.parent.parent):
            if parent.is_symlink() or (parent.exists() and not parent.is_dir()):
                raise ValueError("Workspace dependency directories must be task-local: " + str(parent))
        if os.path.lexists(link):
            raise ValueError("Existing dependency entries are never replaced: " + str(link))
    for link, target in links:
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(os.path.relpath(target, link.parent), target_is_directory=True)
    return {"packages": sorted(visited), "linksCreated": len(links)}


def create(args):
    profile = json.loads(PROFILE.read_text())
    if profile.get("version") != 1:
        raise ValueError("Unsupported worktree profile version")
    includes = list(dict.fromkeys(relative_path(p) for p in profile["include"] + args.include))
    roots = [relative_path(p) for p in profile["rootFiles"]]
    if any(excluded(p, profile, args.with_proof_media) for p in includes):
        raise ValueError("Requested path is excluded by the profile; proof media requires --with-proof-media")
    repo = Path(git(Path(args.repo).expanduser(), "rev-parse", "--show-toplevel"))
    common = git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
    common = str(Path(common).resolve(strict=True))
    if re.search(r"/release-tooling/runner-[a-f0-9]{40}/source/\.git$", common):
        raise ValueError("Task worktrees require a durable repository; Pipeline runner snapshots are retireable")
    destination = Path(args.path).expanduser().absolute()
    if os.path.lexists(destination):
        raise ValueError("Destination already exists; existing worktrees are never modified")
    if not destination.parent.is_dir():
        raise ValueError("Destination parent must already exist")
    destination = destination.parent.resolve() / destination.name
    if args.branch.startswith("-"):
        raise ValueError("Invalid branch name")
    git(repo, "check-ref-format", "--branch", args.branch)
    head = git(repo, "rev-parse", "--verify", "--end-of-options", args.base + "^{commit}")
    if not math.isfinite(args.min_free_gib) or args.min_free_gib < 0:
        raise ValueError("Minimum free space must be finite and nonnegative")
    free = shutil.disk_usage(destination.parent).free
    if free < args.min_free_gib * 1024**3:
        raise ValueError("Insufficient disk headroom for a new worktree")
    path_types = {}
    for path in includes:
        if not git(repo, "ls-tree", head, "--", path):
            raise ValueError("Requested path does not exist at the base commit: " + path)
        path_types[path] = git(repo, "cat-file", "-t", head + ":" + path)
    # Git stores sparse rules in each checkout, not in the shared config.
    # Enabling the extension does not change existing checkout path selections.
    git(repo, "config", "extensions.worktreeConfig", "true")
    git(repo, "worktree", "add", "--no-checkout", "-b", args.branch,
        "--", str(destination), head)
    try:
        # Only this new checkout is owned here. Frozen native inputs must not
        # inherit a Windows user's CRLF conversion or affect sibling worktrees.
        git(destination, "config", "--worktree", "core.autocrlf", "false")
        git(destination, "config", "--worktree", "core.eol", "lf")
        git(destination, "sparse-checkout", "init", "--no-cone")
        patterns = ["/" + p for p in roots]
        patterns += ["/" + p + "/" if path_types[p] == "tree"
                     else "/" + p for p in includes]
        if not args.with_proof_media:
            patterns += ["!/" + p + "/" for p in profile["mediaExcludes"]]
        patterns += ["!" + p for p in profile["alwaysExcludes"]]
        git(destination, "sparse-checkout", "set", "--no-cone", "--stdin",
            input="\n".join(patterns) + "\n")
        # --no-checkout has no populated index yet: materialize only after rules.
        git(destination, "reset", "--hard", head)
        sparse_file = Path(git(destination, "rev-parse", "--git-path", "info/sparse-checkout"))
        if not sparse_file.is_absolute():
            sparse_file = destination / sparse_file
        if not sparse_file.is_file() or git(destination, "config", "--worktree", "--get", "core.sparseCheckout") != "true":
            raise RuntimeError("Missing task-local sparse rules")
        paths = subprocess.run(["git", "-C", str(destination), "ls-files", "-z"],
                               capture_output=True, check=True, timeout=60).stdout
        leaked = [p for p in paths.decode().split("\0") if p and
                  excluded(p, profile, args.with_proof_media) and
                  os.path.lexists(destination / p)]
        if leaked:
            raise RuntimeError("Excluded files were materialized: " + ", ".join(leaked[:5]))
        if os.path.lexists(destination / "node_modules"):
            raise RuntimeError("Unexpected dependency tree in a new worktree")
        shared_inputs = reuse_fresh_generated_inputs(repo, destination, head)
        return {"path": str(destination), "branch": args.branch, "base": head,
                "includes": includes, "proofMediaAllowed": args.with_proof_media,
                "excludedFilesVerified": True, "dependenciesInstalled": False,
                "generatedInputReuse": shared_inputs,
                "workspaceDependencies": link_workspace_dependencies(destination, args.workspace_package, profile)
                if args.workspace_package else None}
    except Exception as error:
        raise RuntimeError(str(error) + "; new checkout retained for inspection at " + str(destination)) from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path")
    parser.add_argument("--repo", default=str(Path(__file__).resolve().parents[2]))
    parser.add_argument("--branch", required=True)
    parser.add_argument("--base", required=True, help="Explicit reviewed commit or ref; resolved once")
    parser.add_argument("--include", action="append", default=[], help="Needed source/test file or directory; repeatable")
    parser.add_argument("--workspace-package", action="append", default=[],
                        help="Opt in to local workspace dependency links for an included package directory; repeatable, no install")
    parser.add_argument("--with-proof-media", action="store_true", help="Explicit opt-in for tasks that need proof/media paths")
    parser.add_argument("--min-free-gib", type=float, default=10)
    args = parser.parse_args()
    try:
        print(json.dumps(create(args), indent=2))
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
