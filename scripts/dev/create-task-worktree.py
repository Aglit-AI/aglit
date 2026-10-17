#!/usr/bin/env python3
"""Create a fresh task worktree with repo defaults before checking out files."""
import argparse
import fnmatch
import json
import math
import os
import re
from pathlib import Path, PurePosixPath
import shutil
import subprocess

PROFILE = Path(__file__).with_name("task-worktree-profile.json")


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
        return {"path": str(destination), "branch": args.branch, "base": head,
                "includes": includes, "proofMediaAllowed": args.with_proof_media,
                "excludedFilesVerified": True, "dependenciesInstalled": False,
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