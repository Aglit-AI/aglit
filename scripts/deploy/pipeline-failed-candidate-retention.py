#!/usr/bin/env python3
"""Explicit guarded failed-build or manual generated-dependency retention; dry-run default."""
import argparse
import ctypes
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import struct
import shutil
import subprocess
import sys
import time
import uuid

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    "worktree_guards", Path(__file__).with_name("prune-merged-worktrees.py"))
guards = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guards)

MANUAL_RECORD_LIMIT = 512 * 1024

MARKER = "packages/public-api/remote-access-dist/.metadata_never_index"
MARKER_BYTES = b"Aglit deploy/generated artifacts are intentionally excluded from Spotlight indexing.\n"

# Original Agle resource checkouts observed in authenticated PipelineState storage.
# This is an exact manual dependency-only cohort, never failed-build authority or
# publication settlement. Source, recovery refs and all release outputs stay put.
LEGACY_RESOURCE_DEPENDENCY_HEADS = {
    "2823564c-8fe2-4885-8e73-22f6032187d6": "f3e9a8008dd726eb82ce2c9190db54a65406e97e",
    "32a0d570-d732-419b-99f7-e98db39d8bdf": "b2bd99c9c6aaf4b17da23964f2db4fe78bbd2413",
    "36e170ac-5bf0-4006-bf5f-ba491640d3b9": "ed4498f1159c7bcd0497c0412ac3f974a8598b63",
    "a713f5b7-9805-4c21-b94d-6bccd4cc9cc9": "f3c083ca33dd39c4f838a41007475c600b96bceb",
    "ba16e591-2262-4908-b6bd-b805714ac98f": "700a33060782120804d6abdce4d21ea1009f3cd7",
    "ca9ccb07-aa05-4516-9ec8-a73175472a5e": "f1b507e8b689f3bedc7686259841c3fb78321ea6",
    "cedd63ec-19eb-4950-ae99-34796ef0719d": "dfa9843aa4825160d6442e74120e972e81051e96",
}

# Exact original Agle installation measured before reusable-v1 adoption. This
# operator-selected migration retires generated dependencies only, not sources,
# caches, publications or their history. Reusable/current lanes are excluded.
LEGACY_PIPELINE_DEPENDENCY_HEADS = {
    "public-api/darwin-arm64-node26/source": "5cd23018a6cb18ae6be3fe74716f907ee067b9d8",
}

# This closed, published one-time bootstrap predates the sibling task directory.
# Admit only its original native producer; never generalize the allowed parent.
BOOTSTRAP_SOURCE = Path("/Users/admin/Projects/aglit-pipeline-bootstrap-dfe718-20261020")
BOOTSTRAP_HEAD = "b2acb3fa2c36ff8444243865414c62d83216920a"
BOOTSTRAP_BRANCH = "refs/heads/codex/pipeline-bootstrap-dfe718-20261020"
BOOTSTRAP_RECEIPTS = {
    "attempt2-build-status.json": "c89b227eb0570cff3fb463e66883fcf283474433acbd6792a7b29bfd25048a71",
    "publish-status.json": "57d60749722942fa6eb78e201fd30203e7b795f820d9064a629a5ba8bb1308c1",
    "publication-verified.json": "b6484afe0e3b81737b44b9be25d3d76c57c2a3f5cf2398bfaff83905fe2206b7",
    "provider-after.json": "65e25101438c7ff1dc6d610cf689595b232843c147e4c0a941579a3061f43047",
    "intent.json": "a66f2f048e5477dd46404978c623bddabf62a6eb6e5e7cab80a59a03f790abd1",
}
BOOTSTRAP_PNPM_HEADERS = {
    "1ed1dc94ffab7effa196f364ccf8870702be83f95265eaac41a87a8bcb3493d5.01a15a1a3b1c-46536-1": "9a702760fab3c6bf927c26ec2da726e13d19d58a86172f8b43fac62a866de66d",
    "1ed1dc94ffab7effa196f364ccf8870702be83f95265eaac41a87a8bcb3493d5.01a15a1e5369-50185-1": "614f1c3e507d4bc73d5decad9c3ac4429f04c16cda8fdf6d18f564ef02a6ae1f",
    "a616d16b4836a3f2c48e1bf7d5f788e4a383ec6854869209741736f4d4973248.01a15a1ad05f-47274-1": "b2edfcca83a653f6681ce3d56c32dc83ecd539ac3c394b7eff12288afe4ace8e",
    "b785c69eb1612b76c71dcba67b940023911d7e861e50e264e7eb1b6712847cd6.01a15a1ed8c9-51290-1": "4a8bd34f7551c0203538d86b3017619281cd13e4cfd27b81ca0cb5a87ed9bffb",
}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def preserved_source_diff(source):
    # diff.autoRefreshIndex can write index.lock even during a metadata probe.
    # Keep guard reads independent of native filesystem watchers, external diff
    # commands and text-conversion drivers, including when the timeout fires.
    return guards.git(source, "-c", "diff.autoRefreshIndex=false", "diff", "HEAD",
                      "--binary", "--full-index", "--abbrev=40", "--no-ext-diff",
                      "--no-textconv", timeout=15).stdout


def directory(path):
    require(path.is_dir() and not path.is_symlink() and path.resolve() == path,
            "missing-or-aliased-directory")


def proof(filename, legacy_dependencies=False):
    st = filename.lstat()
    require(stat.S_ISREG(st.st_mode) and not filename.is_symlink()
            and st.st_size <= 8192, "invalid-owner-observation-file")
    if legacy_dependencies:
        require(st.st_uid == os.getuid() and st.st_nlink == 1 and not (st.st_mode & 0o077),
                "private-original-legacy-authority-required")
    raw = filename.read_bytes()
    value = json.loads(raw)
    fields = {"jobId", "action", "status", "sha", "observedAt", "evidence", "authority"}
    if legacy_dependencies:
        fields.add("failedUpdatedAt")
    require(isinstance(value, dict) and set(value) == fields,
        "invalid-owner-observation-fields")
    require(value["action"] == "build" and value["status"] == "failed"
            and value["authority"] in ("authenticated-pipeline-ui", "authenticated-pipeline-runner"),
            "owner-is-not-a-verified-failed-build")
    require(isinstance(value["jobId"], str) and
            re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", value["jobId"]),
            "invalid-job-id")
    require(isinstance(value["sha"], str) and re.fullmatch(r"[a-f0-9]{40}", value["sha"]),
            "invalid-source-sha")
    require(type(value["observedAt"]) in (int, float)
            and 0 <= time.time() - value["observedAt"] <= (60 if legacy_dependencies else 900),
            "owner-observation-stale-or-future")
    require(isinstance(value["evidence"], str) and 1 <= len(value["evidence"]) <= 1024,
            "missing-owner-evidence")
    return value, hashlib.sha256(raw).hexdigest()


def legacy_inspect(repo, state, observation, refs):
    """Generated dependencies have separate custody from dirty authored source."""
    job, sha = observation["jobId"], observation["sha"]
    source = state.parent / "pipeline-sources" / job
    config = json.loads(Path(os.environ["AGLIT_PIPELINE_RUNNER_CONFIG"]).read_text())
    for selected in (config.get("repo"), config.get("runnerDependencyRoot"),
                     config.get("modelProxyCompilerRoot"), config.get("operatorConfigRoot")):
        if selected:
            require(not (Path(selected) == source or source in Path(selected).parents),
                    "configured-runtime-or-source-root-is-protected")
    for path in (state, source.parent, source):
        directory(path)
    entry = next((row for row in guards.worktrees(repo) if row["worktree"] == str(source)), None)
    branch = "refs/heads/codex/pipeline-candidate-" + job
    require(entry and "locked" not in entry and "prunable" not in entry
            and entry.get("branch") == branch and entry.get("HEAD") == sha,
            "legacy-registration-lock-branch-or-head-mismatch")
    require((source / ".git").is_file() and not (source / ".git").is_symlink(),
            "legacy-source-is-not-original-linked-worktree")
    require(guards.git(source, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()
            == guards.git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip(),
            "legacy-original-git-administration-changed")
    # This mode retains the entire source checkout and its recovery branch.
    # Its original failed revision may be unmerged; only generated dependencies
    # retire. Whole-worktree disposal below still requires merged ancestry.
    require(guards.git(source, "rev-parse", "HEAD").stdout.strip() == sha
            and guards.git(repo, "rev-parse", "--verify", branch).stdout.strip() == sha,
            "legacy-source-recovery-changed")
    require(not guards.is_referenced(refs, source) and not any(label + job in refs for label in (
        "pipeline-build-", "pipeline-dependencies-", "pipeline-deploy-", "pipeline-cleanup-")),
        "legacy-native-process-cwd-open-file-or-job-pin")
    updated = observation.get("failedUpdatedAt")
    require(type(updated) is int and 0 < updated <= observation["observedAt"] * 1000,
            "legacy-failed-completion-time-required")
    return {"path": str(source), "jobId": job, "head": sha, "branch": branch,
            **dependency_snapshot(source, sha, updated)}


def dependency_snapshot(source, sha, updated):
    """Read original pnpm provenance; never mutate source or install metadata."""
    modules = source / "node_modules"
    directory(modules)
    metadata = {}
    values = {}
    for name in (".modules.yaml", ".pnpm-workspace-state-v1.json"):
        file = modules / name
        st = file.lstat()
        require(stat.S_ISREG(st.st_mode) and not file.is_symlink() and st.st_nlink == 1
                and st.st_uid == os.getuid() and 0 < st.st_size <= 4 * 1024 ** 2
                and st.st_mtime_ns <= updated * 1000000 and st.st_ctime_ns <= updated * 1000000,
                "legacy-original-closed-pnpm-metadata-required")
        raw = file.read_bytes()
        values[name] = json.loads(raw)
        metadata[name] = {"sha256": hashlib.sha256(raw).hexdigest(), "dev": st.st_dev,
                          "ino": st.st_ino, "mtimeNs": st.st_mtime_ns, "ctimeNs": st.st_ctime_ns}
    install = values[".pnpm-workspace-state-v1.json"]
    require(set(install) == {"lastValidatedTimestamp", "projects", "pnpmfiles", "settings", "filteredInstall"}
            and type(install["lastValidatedTimestamp"]) is int
            and 0 < install["lastValidatedTimestamp"] <= updated
            and install["pnpmfiles"] == [] and isinstance(install["projects"], dict)
            and str(source) in install["projects"] and len(install["projects"]) <= 128,
            "legacy-original-pnpm-workspace-owner-required")
    require(values[".modules.yaml"].get("layoutVersion") == 5
            and values[".modules.yaml"].get("nodeLinker") == "hoisted"
            and install["settings"].get("nodeLinker") == "hoisted",
            "legacy-known-pnpm-layout-required")
    targets = []
    manifests = {}
    for name in ("pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"):
        file = source / name
        st = file.lstat()
        require(stat.S_ISREG(st.st_mode) and not file.is_symlink() and st.st_nlink == 1
                and st.st_uid == os.getuid() and 0 < st.st_size <= 32 * 1024 ** 2,
                "legacy-original-install-input-required")
        raw = file.read_bytes()
        frozen = guards.git(source, "show", sha + ":" + name, timeout=10).stdout
        require(raw.decode().rstrip("\n") == frozen.rstrip("\n"), "legacy-install-input-changed")
        manifests[str(file)] = hashlib.sha256(raw).hexdigest()
    for project, identity in sorted(install["projects"].items()):
        path = Path(project)
        relative = path.relative_to(source)
        require(path == source or len(relative.parts) == 2 and relative.parts[0] == "packages",
                "legacy-pnpm-project-escapes-original-workspace")
        directory(path)
        manifest = path / "package.json"
        st = manifest.lstat()
        # pnpm can hard-link workspace manifests into generated dependencies.
        # This input is only read and remains outside every deletion target.
        require(stat.S_ISREG(st.st_mode) and not manifest.is_symlink()
                and st.st_uid == os.getuid() and 0 < st.st_size <= 1024 ** 2,
                "legacy-original-package-input-required")
        raw = manifest.read_bytes()
        value = json.loads(raw)
        require(set(identity) == {"name", "version"} and value.get("name") == identity["name"]
                and value.get("version") == identity["version"], "legacy-pnpm-project-identity-changed")
        frozen = guards.git(source, "show", sha + ":" + str(manifest.relative_to(source)), timeout=10).stdout
        require(raw.decode().rstrip("\n") == frozen.rstrip("\n"), "legacy-package-input-changed")
        manifests[str(manifest)] = hashlib.sha256(raw).hexdigest()
        target = path / "node_modules"
        if not os.path.lexists(target):
            continue
        directory(target)
        st = target.lstat()
        require(st.st_uid == os.getuid() and st.st_dev == modules.lstat().st_dev,
                "legacy-original-dependency-owner-or-device-changed")
        require(st.st_mtime_ns <= updated * 1000000 and st.st_ctime_ns <= updated * 1000000,
                "legacy-dependency-root-changed-after-failure")
        require(not guards.git(source, "ls-files", "--", str(target.relative_to(source))).stdout,
                "tracked-dependency-content-is-protected")
        targets.append({"path": str(target), "dev": st.st_dev, "ino": st.st_ino,
                        "mtimeNs": st.st_mtime_ns, "ctimeNs": st.st_ctime_ns})
    require(targets, "legacy-dependency-roots-missing")
    # Dirty source is deliberately retained. Hash its status to detect concurrent
    # edits; no checkout, reset, worktree removal or output cleanup occurs here.
    status = guards.git(source, "status", "--porcelain=v1", "--untracked-files=normal", timeout=15).stdout
    return {"metadata": metadata, "packageInputs": manifests, "targets": targets,
            "preservedSourceStatusSha256": hashlib.sha256(status.encode()).hexdigest(),
            "preservedSourceDiffSha256": hashlib.sha256(preserved_source_diff(source).encode()).hexdigest()}


def require_legacy_guard(state, store_job="idle-legacy-failed-dependency-retention"):
    """Require original heavy/store custody; legacy failed jobs also need idle lanes."""
    require(store_job in ("idle-legacy-failed-dependency-retention",
                          "idle-manual-worktree-dependency-retention"),
            "unknown-retention-store-custody")
    owner = json.loads((Path.home() / ".aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json").read_text())
    require(owner.get("pid") == int(os.environ.get("AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID", "0"))
            and owner.get("family") == "build", "canonical-heavy-lease-required")
    parent = guards.run(["/bin/ps", "-p", str(os.getppid()), "-o", "ppid=,args="], timeout=5).stdout
    require(parent.split()[0] == str(owner["pid"])
            and str(Path(__file__).with_name("pipeline-automatic-retention.cjs")) in parent,
            "original-legacy-retention-parent-required")
    config = json.loads(Path(os.environ["AGLIT_PIPELINE_RUNNER_CONFIG"]).read_text())
    require(Path(config["stateDirectory"]) == state, "original-legacy-state-required")
    root = Path(config.get("releasePipelineDirectory", str(Path.home() / "Projects/aglit-ai-release-pipeline")))
    directory(root)
    store = json.loads((root / "shared/.package-store-lock/owner.json").read_text())
    require(store.get("pid") == os.getppid() and store.get("jobId") == store_job,
            "original-legacy-store-lease-required")
    # Explicit manual scope never removes a lane, its dependency installation,
    # or store content. Its exact registered sibling worktree, configured pins,
    # pnpm provenance and scoped native references are independently revalidated
    # before each removal. An unrelated warm lane must not starve that cleanup.
    if store_job == "idle-manual-worktree-dependency-retention":
        return
    node = guards.run(["/bin/ps", "-p", str(os.getppid()), "-o", "comm="], timeout=5).stdout.strip()
    idle = guards.run([node, "-e", "require(process.argv[1]).assertIdleLanes(process.argv[2])",
                       str(Path(__file__).with_name("pipeline-package-store.cjs")), str(root)],
                      timeout=5, check=False)
    require(idle.returncode == 0, "original-legacy-idle-lane-admission-unavailable")


def scoped_manual_references(source):
    """Native queries are restricted to the exact operator-selected checkout."""
    # Legacy resource children can advertise their original job UUID before
    # entering its checkout. Keep that occurrence protected as well as paths.
    pattern = re.escape(source.name if source.name in LEGACY_RESOURCE_DEPENDENCY_HEADS else str(source))
    found = guards.run(["/usr/bin/pgrep", "-f", pattern], timeout=10, check=False)
    require(found.returncode in (0, 1) and not found.stderr.strip(), "manual-scoped-pgrep-unavailable")
    allowed = {os.getpid(), os.getppid(), int(os.environ.get("AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID", "0"))}
    require(all(int(pid) in allowed for pid in found.stdout.split()), "manual-live-command-reference")
    # Reuse the complete all-user native census instead of recursively walking
    # every dependency entry. Only the already-admitted command owners may name
    # the selected source; open/cwd/mapped references receive no PID exception.
    native_spec = importlib.util.spec_from_file_location(
        "capture_reference_custody", Path(__file__).with_name("package-output-native-custody.py"))
    native = importlib.util.module_from_spec(native_spec)
    native_spec.loader.exec_module(native)
    native.native_closed(source, command_pids={pid for pid in allowed if pid > 0})


def manual_pipeline_clone_identity(repo, source, sha, common, config):
    root = Path(config.get("releasePipelineDirectory", str(Path.home() / "Projects/aglit-ai-release-pipeline")))
    relative = str(source.relative_to(root)) if root in source.parents else ""
    if LEGACY_PIPELINE_DEPENDENCY_HEADS.get(relative) != sha:
        return None
    directory(root)
    require(sys.platform == "darwin" and os.uname().machine == "arm64"
            and Path.home() == Path("/Users/admin"), "manual-original-native-lane-required")
    for selected in (config.get("repo"), config.get("runnerDependencyRoot"),
                     config.get("modelProxyCompilerRoot"), config.get("operatorConfigRoot")):
        if selected:
            pin = Path(selected)
            require(not (pin == source or source in pin.parents), "manual-configured-lane-protected")
    # These are independent Pipeline clones, never linked task worktrees.
    local_git = source / ".git"
    directory(local_git)
    require(guards.git(source, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()
            == str(local_git), "manual-independent-lane-git-required")
    owner, _ = private_manual_record(source.parent / "source-owner.json")
    require(isinstance(owner, dict) and set(owner) == {"version", "repository", "commonDirectory"}
            and owner["version"] == 1 and owner["commonDirectory"] == str(common)
            and Path(owner["repository"]).is_absolute(), "manual-original-lane-owner-required")
    directory(Path(owner["repository"]))
    require(guards.git(Path(owner["repository"]), "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()
            == str(common), "manual-original-lane-owner-administration-changed")
    alternate = local_git / "objects/info/alternates"
    require(alternate.is_file() and not alternate.is_symlink() and alternate.stat().st_size <= 32768
            and alternate.read_text() == str(common / "objects") + "\n",
            "manual-original-lane-alternate-changed")
    require(guards.git(source, "remote", "get-url", "origin").stdout.strip()
            == "https://github.com/Aglit-AI/monorepo.git", "manual-original-lane-origin-changed")
    branch = "refs/heads/codex/pipeline-lane-dependency-recovery-" + sha
    require(guards.git(repo, "rev-parse", "--verify", branch).stdout.strip() == sha
            and guards.git(source, "rev-parse", "HEAD").stdout.strip() == sha
            and guards.merged(repo, sha) == "origin/master", "manual-lane-merged-recovery-reference-required")
    # Unlike unrelated task worktrees, a Pipeline clone also needs every lane
    # idle while the original shared-store lease excludes dependency installers.
    node = guards.run(["/bin/ps", "-p", str(os.getppid()), "-o", "comm="], timeout=5).stdout.strip()
    idle = guards.run([node, "-e", "require(process.argv[1]).assertIdleLanes(process.argv[2])",
                       str(Path(__file__).with_name("pipeline-package-store.cjs")), str(root)],
                      timeout=5, check=False)
    require(idle.returncode == 0, "manual-original-lanes-not-idle")
    scoped_manual_references(source)
    return branch


def manual_bootstrap_identity(source, sha, common):
    if source != BOOTSTRAP_SOURCE:
        return False
    require(sha == BOOTSTRAP_HEAD and sys.platform == "darwin"
            and os.uname().machine == "arm64" and os.getuid() == 501
            and Path.home() == Path("/Users/admin")
            and common == Path("/Users/admin/Projects/aglit-ai/.git"),
            "manual-original-bootstrap-identity-required")
    require(not guards.git(source, "status", "--porcelain=v1", "--untracked-files=normal",
                           timeout=15).stdout.strip(), "manual-bootstrap-source-changed")
    area = Path("/Users/admin/.aglit-ai/package-cd/state/recovery/pipeline-bootstrap-b2ac-20261020")
    directory(area)
    require(area.stat().st_uid == 501 and not area.stat().st_mode & 0o077,
            "manual-private-bootstrap-custody-required")
    receipts = {}
    for name, expected in BOOTSTRAP_RECEIPTS.items():
        value, raw = private_manual_record(area / name)
        require(hashlib.sha256(raw).hexdigest() == expected,
                "manual-original-bootstrap-receipt-changed")
        receipts[name] = value
    build, publication = receipts["attempt2-build-status.json"], receipts["publication-verified.json"]
    require(build["state"] == "ready-to-publish" and build["sourceCommit"] == sha
            and receipts["publish-status.json"]["state"] == "native-deploy-passed"
            and publication["sourceCommit"] == sha and publication["nativeExit"] == "success"
            and publication["ownNativeProcessesClosed"] is True
            and len(publication["workers"]) == 4
            and all(w["moduleExact"] is True and w["percentage"] == 100 for w in publication["workers"]),
            "manual-verified-bootstrap-publication-required")
    retained_ref = "refs/heads/codex/pipeline-bootstrap-dfe718-retained-20261020"
    require(receipts["intent.json"]["retainedRef"] == retained_ref
            and guards.git(source, "rev-parse", "--verify", retained_ref).stdout.strip()
            == "dfe718a21b5e15c5fcdb9b52a718d9e4fb256541",
            "manual-retained-bootstrap-reference-changed")
    artifacts = [(source / row["path"], row["bytes"], row["sha256"]) for row in build["artifacts"]]
    artifacts += [(Path(row["retained"]), row["bytes"], row["sha256"])
                  for row in receipts["intent.json"]["outputs"]]
    require(len(artifacts) == 8, "manual-complete-bootstrap-artifacts-required")
    for file, size, expected in artifacts:
        require(file.resolve() == file and (source in file.parents or area / "retained-dfe" == file.parent),
                "manual-bootstrap-artifact-path-changed")
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            before = os.fstat(stream.fileno())
            require(stat.S_ISREG(before.st_mode) and before.st_uid == 501 and before.st_nlink == 1
                    and not before.st_mode & 0o022 and before.st_size == size and 0 < size <= 16 * 1024 ** 2,
                    "manual-bootstrap-artifact-custody-changed")
            digest = hashlib.sha256(stream.read(size + 1)).hexdigest()
            stamp = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
            require(digest == expected and stamp(before) == stamp(os.fstat(stream.fileno()))
                    == stamp(file.lstat()), "manual-preserved-bootstrap-artifact-changed")
    return True


def manual_source_identity(repo, source, sha):
    require(source.is_absolute(), "absolute-manual-worktree-required")
    directory(source)
    common = Path(guards.git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip())
    directory(common)
    require(common.name == ".git", "manual-original-main-git-administration-required")
    require(guards.configured_source_disposition(source) is None,
            "manual-configured-source-pin-or-inventory-unavailable")
    config = json.loads(Path(os.environ["AGLIT_PIPELINE_RUNNER_CONFIG"]).read_text())
    pipeline_branch = manual_pipeline_clone_identity(repo, source, sha, common, config)
    if pipeline_branch is not None:
        return pipeline_branch
    bootstrap = manual_bootstrap_identity(source, sha, common)
    allowed = common.parent.parent / "aglit-task-worktrees"
    legacy_parent = Path(config["stateDirectory"]).parent / "pipeline-sources"
    legacy_resource = (source.parent == legacy_parent
                       and LEGACY_RESOURCE_DEPENDENCY_HEADS.get(source.name) == sha)
    require((source.parent == allowed or legacy_resource or bootstrap) and source != repo,
            "manual-worktree-outside-exact-owning-parent-or-legacy-cohort")
    entry = next((row for row in guards.worktrees(repo) if row["worktree"] == str(source)), None)
    require(entry and "locked" not in entry and "prunable" not in entry and entry.get("HEAD") == sha
            and entry.get("branch", "").startswith("refs/heads/")
            and entry.get("branch") != "refs/heads/master", "manual-registration-head-or-lock-changed")
    branch = entry["branch"]
    require(not bootstrap or branch == BOOTSTRAP_BRANCH, "manual-original-bootstrap-branch-changed")
    if legacy_resource:
        require(branch == "refs/heads/codex/pipeline-resource-" + source.name,
                "manual-legacy-resource-recovery-branch-changed")
    require((source / ".git").is_file() and not (source / ".git").is_symlink(), "manual-linked-worktree-required")
    require(guards.git(source, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()
            == guards.git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip(),
            "manual-original-git-administration-changed")
    require(guards.git(repo, "rev-parse", "--verify", branch).stdout.strip() == sha
            and guards.git(source, "rev-parse", "HEAD").stdout.strip() == sha
            and guards.merged(repo, sha) == "origin/master", "manual-merged-recovery-reference-changed")
    scoped_manual_references(source)
    return branch


def manual_pnpm_locations(modules):
    legacy = {"allowBuilds", "hoistPattern", "hoistedLocations", "ignoredBuilds", "included",
              "injectedDeps", "layoutVersion", "nodeLinker", "packageManager", "pendingBuilds",
              "prunedAt", "publicHoistPattern", "registries", "skipped", "storeDir",
              "virtualStoreDir", "virtualStoreDirMaxLength"}
    if set(modules) != legacy:
        # Native pnpm 12 omits empty optional fields and records hoistedDependencies.
        required = {"allowBuilds", "hoistPattern", "hoistedDependencies", "included", "layoutVersion",
                    "nodeLinker", "packageManager", "pendingBuilds", "prunedAt", "publicHoistPattern",
                    "skipped", "storeDir", "virtualStoreDir", "virtualStoreDirMaxLength"}
        require(isinstance(modules.get("packageManager"), str)
                and re.fullmatch(r"pnpm@12\.[0-9]+\.[0-9]+", modules["packageManager"])
                and required <= set(modules) <= required | {"hoistedLocations", "injectedDeps",
                                                           "ignoredBuilds", "registries"}
                and isinstance(modules["hoistedDependencies"], dict),
                "manual-unknown-pnpm-metadata")
    locations = modules.get("hoistedLocations", {})
    require(isinstance(locations, dict), "manual-pnpm-producer-or-layout-changed")
    return locations


def bootstrap_historical_pnpm_files(source):
    if source != BOOTSTRAP_SOURCE:
        return {}
    # These original interrupted headers are preserved as such, never finished.
    return {name + suffix: digest for name, header in BOOTSTRAP_PNPM_HEADERS.items()
            for suffix, digest in ((".jsonl", header), (".published", hashlib.sha256(b"").hexdigest()))}


def manual_pnpm_task_state(source, manager, closed_capture_at=None):
    relative = ".pnpm-task-run-state-v1"
    root = source / "node_modules" / relative
    if not os.path.lexists(root):
        require(source != BOOTSTRAP_SOURCE, "manual-original-bootstrap-task-state-required")
        return {}
    require(re.fullmatch(r"pnpm@12\.[0-9]+\.[0-9]+", manager), "manual-unknown-pnpm-task-producer")
    directory(root)
    original = root.lstat()
    names = sorted(p.name for p in root.iterdir())
    require(2 <= len(names) <= 66 and "latest.json" in names, "manual-unknown-pnpm-task-state")
    historical = bootstrap_historical_pnpm_files(source)
    interrupted, interrupted_headers = {}, {}
    if closed_capture_at is not None:
        require(manager == 'pnpm@12.6.0', 'capture-unknown-pnpm-task-producer')
        for name in names:
            match = re.fullmatch(r'([a-f0-9]{64})\.([A-Za-z0-9_-]{1,128})\.jsonl', name)
            if match:
                stem = name[:-6]
                require(stem+'.published' in names and stem+'.finished' not in names,
                        'capture-interrupted-task-pair-required')
                raw, control = capture_pnpm_control(root/name, closed_capture_at, 1024)
                header = json.loads(raw)
                require(raw == (json.dumps({'version':1,'invocation':match[1],'run':match[2]},separators=(',',':'))+'\n').encode(),
                        'capture-original-interrupted-task-header-required')
                interrupted_headers[stem] = header
                interrupted[name] = control['sha256']; interrupted[stem+'.published'] = hashlib.sha256(b'').hexdigest()
        require(len(interrupted) <= 2, 'capture-unknown-interrupted-task-history')
    require(set(historical) <= set(names), "manual-original-bootstrap-task-history-required")
    latest_stamp = (root / "latest.json").lstat()
    metadata, latest = {}, None
    for name in names:
        require(name == "latest.json" or name in historical or name in interrupted
                or re.fullmatch(r"[a-f0-9]{64}\.[A-Za-z0-9_-]{1,128}\.finished", name),
                "manual-unknown-pnpm-task-entry")
        path = root / name
        st = path.lstat()
        require(stat.S_ISREG(st.st_mode) and not path.is_symlink() and st.st_nlink == 1
                and st.st_uid == os.getuid() and not st.st_mode & 0o077
                and (0 < st.st_size <= 1024 if name == "latest.json"
                     else 0 < st.st_size <= 1024 if name in interrupted and name.endswith(".jsonl")
                     else st.st_size == 123 if name in historical and name.endswith(".jsonl")
                     else st.st_size == 0),
                "manual-pnpm-task-record-protected")
        raw = path.read_bytes()
        after = path.lstat()
        require((st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
                == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
                "manual-pnpm-task-record-changed")
        if closed_capture_at is not None:
            require(st.st_mtime_ns <= closed_capture_at*1000000 and st.st_ctime_ns <= closed_capture_at*1000000,
                    'capture-task-state-changed-after-original-closure')
        if name in interrupted:
            require(hashlib.sha256(raw).hexdigest() == interrupted[name], 'capture-interrupted-task-state-changed')
        if name in historical:
            require(hashlib.sha256(raw).hexdigest() == historical[name]
                    and st.st_mtime_ns < latest_stamp.st_mtime_ns,
                    "manual-original-bootstrap-task-history-changed")
            if name.endswith(".jsonl"):
                invocation, run = name[:-6].split(".", 1)
                require(json.loads(raw) == {"version": 1, "invocation": invocation, "run": run},
                        "manual-original-bootstrap-task-header-changed")
        metadata[relative + "/" + name] = {"sha256": hashlib.sha256(raw).hexdigest(), "dev": st.st_dev,
                                            "ino": st.st_ino, "mtimeNs": st.st_mtime_ns,
                                            "ctimeNs": st.st_ctime_ns}
        if name == "latest.json":
            latest = json.loads(raw)
    require(isinstance(latest, dict) and set(latest) == {"version", "invocation", "run"}
            and type(latest["version"]) is int and latest["version"] == 1
            and isinstance(latest["invocation"], str) and re.fullmatch(r"[a-f0-9]{64}", latest["invocation"])
            and isinstance(latest["run"], str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", latest["run"])
            and (latest["invocation"] + "." + latest["run"] + ".finished" in names
                 or closed_capture_at is not None and latest["invocation"] + "." + latest["run"] + ".jsonl" in interrupted
                 and latest["invocation"] + "." + latest["run"] + ".published" in interrupted
                 and interrupted_headers.get(latest["invocation"] + "." + latest["run"]) == latest),
            "manual-pnpm-task-not-finished")
    if interrupted:
        stem = latest['invocation']+'.'+latest['run']
        require(set(interrupted) == {stem+'.jsonl',stem+'.published'} and stem+'.finished' not in names,
                'capture-only-original-latest-interrupted-task-admitted')
    after = root.lstat()
    require((original.st_dev, original.st_ino, original.st_mtime_ns, original.st_ctime_ns)
            == (after.st_dev, after.st_ino, after.st_mtime_ns, after.st_ctime_ns)
            and sorted(p.name for p in root.iterdir()) == names, "manual-pnpm-task-directory-changed")
    metadata[relative] = {"sha256": hashlib.sha256(json.dumps(names).encode()).hexdigest(),
                          "dev": original.st_dev, "ino": original.st_ino,
                          "mtimeNs": original.st_mtime_ns, "ctimeNs": original.st_ctime_ns}
    return metadata


def native_sharing_volume(path):
    class Attributes(ctypes.Structure):
        _fields_ = [("count", ctypes.c_uint16), ("reserved", ctypes.c_uint16)] + [
            (name, ctypes.c_uint32) for name in ("common", "volume", "directory", "file", "fork")]
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        attrs = Attributes(5, 0, 0x80000000, 0x40000, 0, 0, 0)
        data = ctypes.create_string_buffer(64)
        require(ctypes.CDLL(None).fgetattrlist(fd, ctypes.byref(attrs), data, 64, 0) == 0
                and struct.unpack_from("=I5I", data.raw) == (40, 0x80000000, 0x40000, 0, 0, 0),
                "manual-native-sharing-volume-unavailable")
        return str(uuid.UUID(bytes=data.raw[24:40]))
    finally:
        os.close(fd)


def native_sharing_completion(value, source, sha, target, metadata_sha, volume):
    require(isinstance(value, dict) and set(value) == {"kind", "identity", "at", "totals", "complete",
                                                     "introducedSharedWritableFiles"}
            and value["kind"] == "aglit-pnpm-native-sharing-v2" and value["complete"] is True
            and value["introducedSharedWritableFiles"] is False
            and type(value["at"]) in (int, float) and 0 < value["at"] <= time.time(),
            "manual-native-sharing-completion-protected")
    identity = value["identity"]
    require(isinstance(identity, dict) and set(identity) == {"modules", "inode", "volume", "metadataSha256", "source"}
            and {k: v for k, v in identity.items() if k != "source"}
            == {"modules": target["path"], "inode": str(target["ino"]), "volume": volume,
                "metadataSha256": metadata_sha}
            and isinstance(identity["source"], str) and re.fullmatch(r"[a-f0-9]{40}", identity["source"]),
            "manual-native-sharing-identity-changed")
    if identity["source"] != sha:
        # A dependency-cache hit can advance HEAD without rewriting this audit.
        # Keep its original attribution; this record never supplies disposal authority.
        original = guards.git(source, "cat-file", "-t", identity["source"], timeout=10, check=False)
        require(original.returncode == 0 and original.stdout.strip() == "commit" and not original.stderr.strip(),
                "manual-native-sharing-source-history-unavailable")
    totals = value["totals"]
    fields = {"inspected", "directories", "sharedFiles", "privateBytesBeforeSharing", "alreadyShared",
              "preservedNoCasMatch", "preservedMetadata", "preservedHardlinkOrSpecial",
              "detachedHardlinkFiles", "logicalBytes"}
    require(isinstance(totals, dict) and set(totals) == fields
            and all(type(v) is int and 0 <= v <= 16 * 1024**3 for v in totals.values())
            and totals["inspected"] <= 250000 and totals["directories"] <= 50000
            and totals["logicalBytes"] <= 8 * 1024**3,
            "manual-native-sharing-totals-protected")


def sharing_stamp(st):
    return {"dev": st.st_dev, "ino": st.st_ino, "mtimeNs": st.st_mtime_ns, "ctimeNs": st.st_ctime_ns}


def manual_native_sharing_state(source, sha, targets, metadata_sha):
    result, volume = {}, None
    for target in targets:
        modules = Path(target["path"])
        root = modules / ".aglit-native-sharing"
        if not os.path.lexists(root):
            continue
        directory(root)
        before = root.lstat()
        require(before.st_uid == os.getuid() and not before.st_mode & 0o077 and not before.st_flags
                and before.st_dev == target["dev"], "manual-native-sharing-directory-protected")
        names = sorted(os.listdir(root))
        require(names in ([], ["last-completed.json"]), "manual-native-sharing-open-or-unknown-custody")
        files = {}
        for name in names:
            path = root / name
            st = path.lstat()
            require(not st.st_flags and 0 < st.st_size <= 16384,
                    "manual-native-sharing-record-protected")
            value, raw = private_manual_record(path)
            if volume is None:
                volume = native_sharing_volume(source)
            native_sharing_completion(value, source, sha, target, metadata_sha, volume)
            require(sharing_stamp(path.lstat()) == sharing_stamp(st),
                    "manual-native-sharing-record-changed")
            files[name] = {**sharing_stamp(st), "sha256": hashlib.sha256(raw).hexdigest(),
                           "raw": raw.decode("utf-8")}
        require(sharing_stamp(root.lstat()) == sharing_stamp(before) and sorted(os.listdir(root)) == names,
                "manual-native-sharing-directory-changed")
        result[str(root.relative_to(source))] = {"directory": sharing_stamp(before), "files": files}
    return result


def validate_manual_native_sharing_state(selection, source, sha):
    states = selection.get("nativeSharingState", {})
    targets = {str((Path(t["path"]) / ".aglit-native-sharing").relative_to(source)): t
               for t in selection["targets"]}
    require(isinstance(states, dict) and set(states) <= set(targets),
            "manual-original-native-sharing-selection-invalid")
    volume = None
    for key, state in states.items():
        require(isinstance(state, dict) and set(state) == {"directory", "files"}
                and isinstance(state["files"], dict) and set(state["files"]) <= {"last-completed.json"},
                "manual-original-native-sharing-state-invalid")
        for item in [state["directory"], *state["files"].values()]:
            extra = {"sha256", "raw"} if item is not state["directory"] else set()
            require(isinstance(item, dict) and set(item) == {"dev", "ino", "mtimeNs", "ctimeNs"} | extra
                    and all(type(item[k]) is int and item[k] > 0 for k in ("dev", "ino", "mtimeNs", "ctimeNs"))
                    and item["dev"] == targets[key]["dev"], "manual-original-native-sharing-identity-invalid")
        for item in state["files"].values():
            require(isinstance(item["raw"], str) and 0 < len(item["raw"].encode()) <= 16384
                    and hashlib.sha256(item["raw"].encode()).hexdigest() == item["sha256"],
                    "manual-original-native-sharing-record-changed")
            if volume is None:
                volume = native_sharing_volume(source)
            native_sharing_completion(json.loads(item["raw"]), source, sha, targets[key],
                                      selection["metadata"][".modules.yaml"]["sha256"], volume)


def recheck_manual_native_sharing_target(selection, source, sha, target):
    key = str((Path(target["path"]) / ".aglit-native-sharing").relative_to(source))
    expected = {key: selection["nativeSharingState"][key]} if key in selection.get("nativeSharingState", {}) else {}
    require(manual_native_sharing_state(source, sha, [target], selection["metadata"][".modules.yaml"]["sha256"])
            == expected, "manual-native-sharing-custody-changed-before-retirement")


def closed_capture_pnpm_contract(source, sha, closed_at, authority):
    # This only selects PNPM grammar. The caller still owns the original
    # journal/native/lease/current/donor admission and every destructive gate.
    require(isinstance(authority, dict)
            and authority.get('kind') == 'aglit-package-cd-capture-dependency-authority-v1'
            and authority.get('version') == 1 and authority.get('sourceRoot') == str(source)
            and authority.get('sourceCommit') == sha and authority.get('closedAt') == closed_at
            and authority.get('targetId') in ('public-api', 'desktop-mac', 'web-app')
            and isinstance(authority.get('requestId'), str)
            and re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}', authority['requestId'])
            and source == Path.home()/'.aglit-ai/package-cd/state/build-attempts'/authority['targetId']/authority['requestId']/'source'
            and type(closed_at) is int and 0 < closed_at <= int(time.time()*1000),
            'capture-original-closed-pnpm-grammar-contract-required')
    return {'sourceRoot': str(source), 'sourceCommit': sha, 'closedAt': closed_at}


def capture_pnpm_control(path, closed_at, maximum=1024**2, minimum=1):
    path = Path(path); initial = path.lstat()
    require(path.resolve() == path and stat.S_ISREG(initial.st_mode)
            and initial.st_uid == os.getuid() and initial.st_nlink == 1
            and not initial.st_mode & 0o022 and not initial.st_flags
            and minimum <= initial.st_size <= maximum
            and initial.st_mtime_ns <= closed_at*1000000 and initial.st_ctime_ns <= closed_at*1000000,
            'capture-original-pnpm-control-protected')
    fd = os.open(path, os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        before = os.fstat(fd); raw = b''
        while len(raw) < before.st_size:
            piece = os.read(fd, min(65536, before.st_size-len(raw)))
            require(piece, 'capture-pnpm-control-short-read'); raw += piece
        identity = lambda s: [s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid,
                              s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns]
        require(identity(initial) == identity(before) == identity(os.fstat(fd)) == identity(path.lstat()),
                'capture-original-pnpm-control-changed')
        return raw, {'path':str(path), 'native':identity(before),
                     'sha256':hashlib.sha256(raw).hexdigest()}
    finally: os.close(fd)


def capture_desktop_rebuild_cache(entry, source, sha, closed_at):
    # This exact committed producer writes only version strings and a compiler
    # policy digest. A dotfile name alone is never generated-file authority.
    require(entry == source/'packages/desktop-app/node_modules/.rebuild-cache.json',
            'capture-original-desktop-rebuild-cache-path-required')
    producer = source/'packages/desktop-app/scripts/smart-rebuild.js'
    script, producer_control = capture_pnpm_control(producer, closed_at, 16384)
    frozen = guards.git(source, 'show', sha+':packages/desktop-app/scripts/smart-rebuild.js', timeout=10).stdout.encode()
    require(script == frozen and producer_control['sha256']
            == '12ae92603345490bd352be195443bffbb832d4d5e9697d24a49a612bf9de56f9',
            'capture-original-desktop-rebuild-cache-producer-required')
    raw, control = capture_pnpm_control(entry, closed_at, 2048)
    value = json.loads(raw); versions = value.get('versions') if isinstance(value,dict) else None
    modules = versions.get('modules') if isinstance(versions,dict) else None
    require(isinstance(value,dict) and list(value) == ['hash','versions']
            and isinstance(versions,dict) and list(versions) == ['electron','modules','publicMacCompiler']
            and isinstance(modules,dict) and list(modules) == ['gl','better-sqlite3','sharp','@hurdlegroup/robotjs']
            and all(isinstance(v,str) and len(v) <= 128
                    and (v == 'unknown' or re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?',v))
                    for v in [versions['electron'],*modules.values()])
            and isinstance(versions['publicMacCompiler'],str)
            and re.fullmatch(r'[a-f0-9]{64}',versions['publicMacCompiler'])
            and isinstance(value['hash'],str) and re.fullmatch(r'[a-f0-9]{32}',value['hash'])
            and value['hash'] == hashlib.md5(json.dumps(versions,separators=(',',':')).encode()).hexdigest()
            and raw == json.dumps(value,indent=2).encode(),
            'capture-original-desktop-rebuild-cache-schema-required')
    return {'cache':control,'producer':producer_control}


def capture_desktop_copy_producer(source, sha, closed_at):
    # Only these exact original before-pack implementations materialize these inputs.
    # Never execute the packaging hook or infer custody from a package spelling.
    scripts = []
    for name, digests in (
            ('before-pack.js', {
                '87d69018eadba0cd077d5ee73832acb884d9d8a8715f57e71b7243d46fa1f558',
                # Historical hook: same copy sources, with undici/ws required and
                # the cloudflared refresh after the provider dependency closure.
                '1b6fb87e0679df2ab1d1254adf3232c6561880c7ee3068df216da5700cb98264',
            }),
            ('utils/provider-runtime-deps.js', {'769e6ca4d69651c9917ab308e35f525d3c2c5539e6f69dcbdcb36bf5d62ff2e5'})):
        file = source/'packages/desktop-app/scripts'/name
        raw, control = capture_pnpm_control(file, closed_at)
        require(control['sha256'] in digests and raw == guards.git(source, 'show', sha+':'+str(file.relative_to(source)), timeout=10).stdout.encode(),
                'capture-original-desktop-copy-producer-required')
        scripts.append(control)
        if name == 'before-pack.js': hook = raw.decode()
    node = guards.run(['/bin/ps', '-p', str(os.getppid()), '-o', 'comm='], timeout=5).stdout.strip()
    program = "const f=require('fs'),p=require('path'),root=p.resolve(process.argv[2],'..')+p.sep,exists=f.existsSync,read=f.readFileSync,real=f.realpathSync.native;f.existsSync=x=>p.resolve(x).startsWith(root)&&exists(x);f.realpathSync.native=x=>{const v=real(x);if(!v.startsWith(root))throw Error();return v};f.readFileSync=(x,...a)=>{if(!real(x).startsWith(root))throw Error();return read(x,...a)};const v=require(process.argv[1]).collectProviderRuntimeDependencyClosure({nodeModulesRoot:process.argv[2],targetPlatform:'darwin',targetArch:'arm64'});if(v.missing.length||v.resolved.length>512)throw Error();process.stdout.write(JSON.stringify(v.resolved));"
    try:
        output = guards.run([node, '-e', program, scripts[1]['path'], str(source/'node_modules')], timeout=15).stdout
    except RuntimeError:
        raise ValueError('capture-original-desktop-copy-closure-unavailable') from None
    require(len(output.encode()) <= 1024**2, 'capture-desktop-copy-closure-bound')
    require(all(capture_pnpm_control(Path(control['path']),closed_at)[1] == control for control in scripts),
            'capture-desktop-copy-producer-changed-during-read')
    closure = json.loads(output)
    require(isinstance(closure,list) and len(closure) <= 512, 'capture-desktop-copy-closure-required')
    allowed = {}
    for row in closure:
        require(isinstance(row,dict) and set(row) == {'name','actualName','version','packageDir'}
                and isinstance(row['name'],str) and re.fullmatch(r'(?:@[a-z0-9._-]+/)?[a-z0-9._-]+',row['name'])
                and isinstance(row['packageDir'],str), 'capture-desktop-copy-closure-entry-required')
        allowed[row['name']] = Path(row['packageDir'])
    workspace = re.search(r"const aglitAiPackages = \[([^\]]+)\];", hook).group(1)
    required = hook.split('const requiredRuntimePackages = [',1)[1].split('];',1)[0]
    names = re.findall(r"name: '([^']+)'", required) + ['@ffmpeg-installer/darwin-arm64','cloudflared']
    for name in names:
        route = source/'node_modules'/name
        if os.path.lexists(route): allowed[name] = route.resolve(strict=True)
    image = source/'node_modules/@img'
    if os.path.lexists(image):
        directory(image); entries = list(image.iterdir())
        require(len(entries) <= 128, 'capture-desktop-copy-image-bound')
        for entry in entries: allowed['@img/'+entry.name] = entry.resolve(strict=True)
    for name in re.findall(r"'([^']+)'", workspace): allowed['@aglit-ai/'+name] = source/'packages'/name
    controls = {}
    for route in allowed.values():
        require(source in route.parents and route.resolve(strict=True) == route,
                'capture-desktop-copy-producer-outside-source')
        _, control = capture_pnpm_control(route/'package.json', closed_at)
        controls[control['path']] = control
    return allowed, {'scripts':scripts,'manifests':sorted(controls.values(),key=lambda row:row['path']),'entries':[]}


def capture_locked_pnpm_snapshots(source, sha, closed_at):
    lock, _ = capture_pnpm_control(source/'pnpm-lock.yaml', closed_at, 32*1024**2)
    frozen = guards.git(source, 'show', sha+':pnpm-lock.yaml', timeout=10).stdout.encode()
    require(lock == frozen, 'capture-original-registry-lock-required')
    snapshots = lock.decode().split('\nsnapshots:\n')
    require(2 <= len(snapshots) <= 3, 'capture-original-registry-snapshots-required')
    return snapshots[1:]


def capture_ignored_workspace(entry, source, sha, projects, closed_at, locations=None, materialized=False, producer_path=None):
    # Admit a renamed package only against an original producer input, never
    # by the .ignored_ spelling alone. Workspace copies match committed bytes;
    # registry copies match the exact package/version in hoistedLocations.
    if not materialized and not entry.name.startswith('.ignored_'): return None
    name = entry.name if materialized else entry.name[len('.ignored_'):]
    require(re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,127}', name), 'capture-unknown-ignored-package-name')
    expected = entry.parent.name+'/'+name if entry.parent.name.startswith('@') else name
    directory(entry); before = entry.lstat()
    require(before.st_uid == os.getuid() and not before.st_mode & 0o022 and not before.st_flags
            and before.st_mtime_ns <= closed_at*1000000 and before.st_ctime_ns <= closed_at*1000000,
            'capture-ignored-package-directory-protected')
    raw, manifest = capture_pnpm_control(entry/'package.json', closed_at)
    package = json.loads(raw)
    require(isinstance(package.get('version'),str), 'capture-ignored-package-manifest-identity-required')
    registry_name = package.get('name')
    if registry_name != expected:
        # Codex publishes its platform payload under an npm alias. Admit only
        # that exact alias in the original committed pnpm snapshot, then still
        # require byte-identical manifest custody at its declared hoisted input.
        require(expected == '@openai/codex-darwin-arm64' and registry_name == '@openai/codex'
                and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-darwin-arm64', package['version']),
                'capture-ignored-package-manifest-identity-required')
        snapshots = capture_locked_pnpm_snapshots(source, sha, closed_at)
        owner = '@openai/codex@'+package['version'].removesuffix('-darwin-arm64')
        blocks = [match for section in snapshots for match in re.finditer(r"(?m)^  '"+re.escape(owner)+r"':\n    optionalDependencies:\n((?:      '[^'\n]+': '[^'\n]+'\n)+)", section)]
        declaration = "      '"+expected+"': '"+registry_name+'@'+package['version']+"'\n"
        require(len(blocks) == 1 and declaration in blocks[0].group(1).splitlines(keepends=True),
                'capture-ignored-alias-not-in-original-lock')
    matches = [p for p, value in projects.items() if value == expected and p != source]
    if matches:
        require(len(matches) == 1 and matches[0].parent == source/'packages',
                'capture-ignored-package-is-not-original-workspace')
        project = matches[0]; current, producer = capture_pnpm_control(project/'package.json', closed_at)
        frozen = guards.git(source, 'show', sha+':'+str((project/'package.json').relative_to(source)), timeout=10).stdout.encode()
        require(raw == current == frozen, 'capture-ignored-package-manifest-is-not-original-committed-workspace')
        binding = {'kind':'committed-workspace-package', 'logicalDirectory':str(project),
                   'resolvedDirectory':str(project), 'native':sharing_stamp(project.lstat()),
                   'link':None, 'manifest':producer}
    else:
        key = registry_name+'@'+package['version']; registry = locations or {}; keys = [key]
        if key not in registry:
            # pnpm records peer-qualified package IDs rather than bare versions.
            # Recognize only complete IDs also present in the original frozen
            # snapshot; the original producer route and bytes remain mandatory.
            snapshots = capture_locked_pnpm_snapshots(source, sha, closed_at)
            locked = {line[2:-1].removeprefix("'").removesuffix("'")
                      for section in snapshots for line in section.splitlines()
                      if line.startswith('  ') and not line.startswith('   ') and line.endswith(':')}
            keys = [name for name in registry if name.startswith(key+'(') and name.endswith(')') and name in locked]
        require(0 < len(keys) <= 128 and all(isinstance(registry.get(name),list)
                and 0 < len(registry[name]) <= 128 for name in keys),
                'capture-ignored-package-not-in-original-pnpm-locations')
        candidates = [(name,relative) for name in keys for relative in registry[name]]
        require(len(candidates) <= 128, 'capture-ignored-producer-location-bound')
        binding = None
        for key, relative in candidates:
            require(isinstance(relative,str) and not Path(relative).is_absolute()
                    and '..' not in Path(relative).parts, 'capture-ignored-producer-location-escape')
            logical = source/relative
            if logical == entry: continue
            require('node_modules' in logical.relative_to(source).parts,
                    'capture-ignored-producer-location-required')
            try: original = logical.lstat()
            except FileNotFoundError: continue
            require(stat.S_ISDIR(original.st_mode) or stat.S_ISLNK(original.st_mode),
                    'capture-ignored-producer-directory-protected')
            link = os.readlink(logical) if logical.is_symlink() else None
            resolved = logical.resolve(strict=True)
            require(source in resolved.parents, 'capture-ignored-producer-alias-outside-source')
            if producer_path is not None and resolved != producer_path: continue
            current, producer = capture_pnpm_control(resolved/'package.json', closed_at)
            require(sharing_stamp(logical.lstat()) == sharing_stamp(original)
                    and (os.readlink(logical) if logical.is_symlink() else None) == link,
                    'capture-ignored-producer-route-changed')
            if current == raw:
                binding = {'kind':'pnpm-hoisted-package','packageId':key,
                           'logicalDirectory':str(logical),'resolvedDirectory':str(resolved),
                           'native':sharing_stamp(original),'link':link,'manifest':producer}
                break
        require(binding is not None, 'capture-ignored-package-not-identical-to-declared-producer-input')
    require(sharing_stamp(entry.lstat()) == sharing_stamp(before), 'capture-ignored-package-directory-changed')
    return {'path':str(entry),'native':sharing_stamp(before),'packageName':expected,
            'manifest':manifest,'producer':binding}


def manual_backup_tree(entry, closed_at):
    # A recognized package name/manifest does not admit later user additions.
    # Bind the complete bounded original backup, without following any links.
    original = entry.lstat()
    rows, total, started = [], 0, time.monotonic()
    def visit(path):
        nonlocal total
        require(len(rows) < 10000 and time.monotonic()-started < 10,
                'manual-backup-tree-inventory-bound')
        before = path.lstat()
        require(before.st_dev == original.st_dev and before.st_uid == os.getuid() and not before.st_mode & 0o022
                and not before.st_flags and before.st_mtime_ns <= closed_at*1000000
                and before.st_ctime_ns <= closed_at*1000000,
                'manual-original-backup-member-protected')
        native = [before.st_dev, before.st_ino, before.st_mode, before.st_uid, before.st_gid,
                  before.st_nlink, before.st_size, before.st_mtime_ns, before.st_ctime_ns]
        if stat.S_ISDIR(before.st_mode):
            names = sorted(p.name for p in path.iterdir())
            require(len(rows)+len(names) < 10000, 'manual-backup-tree-inventory-bound')
            rows.append([str(path.relative_to(entry)), 'directory', native, names])
            for name in names: visit(path/name)
            require(sharing_stamp(path.lstat()) == sharing_stamp(before)
                    and sorted(p.name for p in path.iterdir()) == names,
                    'manual-original-backup-directory-changed')
        else:
            require(stat.S_ISREG(before.st_mode), 'manual-unknown-backup-member')
            total += before.st_size
            require(total <= 64*1024**2, 'manual-backup-byte-bound')
            _, control = capture_pnpm_control(path, closed_at, 32*1024**2, minimum=0)
            require(control['native'] == native, 'manual-original-backup-member-changed')
            rows.append([str(path.relative_to(entry)), 'file', native, control['sha256']])
    visit(entry)
    require(sharing_stamp(entry.lstat()) == sharing_stamp(original), 'manual-original-backup-root-changed')
    return {'count':len(rows), 'bytes':total,
            'sha256':hashlib.sha256(json.dumps(rows,separators=(',',':')).encode()).hexdigest()}


def validate_manual_backup_context(selection, source, sha):
    original = selection.get('manualPnpmBackups')
    if original is None: return
    metadata = selection['metadata']
    cutoff = min(metadata[name][field] for name in ('.modules.yaml','.pnpm-workspace-state-v1.json')
                 for field in ('mtimeNs','ctimeNs')) // 1000000
    require(isinstance(original,dict) and set(original) == {'sourceRoot','sourceCommit','closedAt','ignoredWorkspacePackages'}
            and original['sourceRoot'] == str(source) and original['sourceCommit'] == sha
            and type(original['closedAt']) is int and original['closedAt'] == cutoff
            and isinstance(original['ignoredWorkspacePackages'],list)
            and 0 < len(original['ignoredWorkspacePackages']) <= 128,
            'manual-original-backup-selection-required')
    seen = set()
    for item in original['ignoredWorkspacePackages']:
        require(isinstance(item,dict) and set(item) == {'path','native','packageName','manifest','producer','manualTree'},
                'manual-original-backup-binding-required')
        path = Path(item['path'])
        require(path.name.startswith('.ignored_') and str(path) not in seen
                and any(Path(t['path']) in path.parents for t in selection['targets']),
                'manual-original-backup-outside-targets')
        seen.add(str(path))
        tree = item['manualTree']
        require(isinstance(tree,dict) and set(tree) == {'count','bytes','sha256'}
                and type(tree['count']) is int and 0 < tree['count'] <= 10000
                and type(tree['bytes']) is int and 0 <= tree['bytes'] <= 64*1024**2
                and isinstance(tree['sha256'],str) and re.fullmatch(r'[a-f0-9]{64}',tree['sha256']),
                'manual-original-backup-tree-required')


def recheck_capture_pnpm_entries(selection, source, target, retired_roots=(), retired_parent_controls=()):
    manual = selection.get('manualPnpmBackups') is not None
    require(not manual or selection.get('closedCapturePnpm') is None, 'manual-rejects-capture-authority')
    if manual: validate_manual_backup_context(selection, source, selection['head'])
    original = selection.get('closedCapturePnpm') or selection.get('manualPnpmBackups')
    if original is None: return
    fields = {'sourceRoot','sourceCommit','closedAt','ignoredWorkspacePackages'}
    require(isinstance(original,dict) and fields <= set(original) <= fields | {'desktopRebuildCache','desktopPackageCopies'}
            and original['sourceRoot'] == str(source), 'capture-original-pnpm-selection-required')
    root = Path(target['path']); planned = [Path(t['path']) for t in selection['targets']]
    cached = original.get('desktopRebuildCache')
    if cached is not None and root == source/'packages/desktop-app/node_modules':
        require(capture_desktop_rebuild_cache(root/'.rebuild-cache.json', source, original['sourceCommit'], original['closedAt'])
                == cached, 'capture-original-desktop-rebuild-cache-changed-before-claim')
    # Only this native run supplies roots AFTER durable remove-complete and
    # held-original-inode emptiness. A replacement or unexplained absence fails.
    require(all(Path(p) in planned and not os.path.lexists(p) for p in retired_roots),
            'capture-original-retired-producer-root-replaced')
    copies = original.get('desktopPackageCopies')
    if copies is not None:
        require(isinstance(copies,dict) and set(copies) == {'scripts','manifests','entries'},
                'capture-original-desktop-copy-selection-required')
        for control in [*copies['scripts'],*copies['manifests']]:
            if not any(Path(p) in Path(control['path']).parents for p in retired_roots):
                require(capture_pnpm_control(Path(control['path']), original['closedAt'])[1] == control,
                        'capture-desktop-copy-input-changed-before-claim')
    for item in [*original['ignoredWorkspacePackages'],*(copies['entries'] if copies else [])]:
        entry = Path(item['path'])
        if root not in entry.parents: continue
        directory(entry)
        require(sharing_stamp(entry.lstat()) == item['native'], 'capture-ignored-package-changed-before-claim')
        _, control = capture_pnpm_control(Path(item['manifest']['path']), original['closedAt'])
        require(control == item['manifest'], 'capture-ignored-manifest-changed-before-claim')
        if manual:
            require(manual_backup_tree(entry, original['closedAt']) == item['manualTree'],
                    'manual-original-backup-tree-changed-before-claim')
        producer = item['producer']; logical = Path(producer['logicalDirectory'])
        expected_parent = producer['native']
        for parent in retired_parent_controls:
            require(isinstance(parent,dict) and set(parent) == {'root','path','original','native'}
                    and parent['root'] in retired_roots and Path(parent['root']) in planned
                    and Path(parent['path']) == Path(parent['root']).parent,
                    'capture-original-retired-parent-control-required')
            if str(logical) == parent['path']:
                require(parent['original'] == producer['native']
                        and all(parent['native'][k] == producer['native'][k] for k in ('dev','ino')),
                        'capture-original-producer-parent-identity-changed')
                expected_parent = parent['native']
        if not any(Path(p) in logical.parents for p in retired_roots):
            require(sharing_stamp(logical.lstat()) == expected_parent
                    and (os.readlink(logical) if logical.is_symlink() else None) == producer['link']
                    and str(logical.resolve(strict=True)) == producer['resolvedDirectory'],
                    'capture-ignored-producer-route-changed-before-claim')
            _, control = capture_pnpm_control(Path(producer['manifest']['path']), original['closedAt'])
            require(control == producer['manifest'], 'capture-ignored-producer-manifest-changed-before-claim')
    if root == source/'node_modules':
        for name in ('.modules.yaml','.pnpm-workspace-state-v1.json'):
            # Manual backup cutoff precedes both validated-install controls;
            # those controls themselves are bound by their exact original stamps.
            raw, control = capture_pnpm_control(root/name, int(time.time()*1000) if manual else original['closedAt'], 4*1024**2)
            expected = selection['metadata'][name]; native = control['native']
            require(control['sha256'] == expected['sha256'] and [native[i] for i in (0,1,7,8)]
                    == [expected[k] for k in ('dev','ino','mtimeNs','ctimeNs')],
                    'capture-original-pnpm-metadata-changed-before-claim')
            if name == '.modules.yaml': modules = json.loads(raw)
        fresh = manual_pnpm_task_state(source, modules['packageManager'], None if manual else original['closedAt'])
        expected = {k:v for k,v in selection['metadata'].items() if k.startswith('.pnpm-task-run-state-v1')}
        require(fresh == expected, 'capture-original-task-state-changed-before-claim')


def manual_inspect(repo, state, source, sha, source_identity=manual_source_identity, closed_at=None, closed_capture=None):
    branch = source_identity(repo, source, sha)
    capture = closed_capture_pnpm_contract(source, sha, closed_at, closed_capture) if closed_capture is not None else None
    snapshot = dependency_snapshot(source, sha, closed_at if closed_at is not None else int(time.time() * 1000))
    modules = json.loads((source / "node_modules/.modules.yaml").read_text())
    if source == BOOTSTRAP_SOURCE:
        store = Path("/Users/admin/Library/pnpm/store/v11")
        directory(store)
        require(modules.get("storeDir") == str(store) and store.stat().st_uid == 501
                and store.stat().st_ino == 447748245 and not store.stat().st_mode & 0o022
                and store.stat().st_dev == source.stat().st_dev
                and snapshot["metadata"][".modules.yaml"]["sha256"]
                == "c46dbdb30792efba29c81285726dbdf832be9da34488379fc943fdb8685fe7be",
                "manual-original-bootstrap-pnpm-producer-changed")
    locations = manual_pnpm_locations(modules)
    declared_manager = json.loads((source / "package.json").read_text()).get("packageManager")
    require(isinstance(modules["packageManager"], str)
            and re.fullmatch(r"pnpm@[0-9]+\.[0-9]+\.[0-9]+", modules["packageManager"])
            and (declared_manager is None or isinstance(declared_manager, str)
                 and modules["packageManager"] == declared_manager.split("+")[0])
            and modules["virtualStoreDir"] == ".pnpm",
            "manual-pnpm-producer-or-layout-changed")
    native_state = manual_native_sharing_state(source, sha, snapshot["targets"],
                                               snapshot["metadata"][".modules.yaml"]["sha256"])
    task_state = manual_pnpm_task_state(source, modules["packageManager"], closed_at if capture else None)
    snapshot["metadata"].update(task_state)
    projects = json.loads((source / "node_modules/.pnpm-workspace-state-v1.json").read_text())["projects"]
    workspace_projects = {Path(project): identity["name"] for project, identity in projects.items()}
    sparse_workspace_links = []
    ignored_workspace_packages = []
    desktop_rebuild_cache = None
    desktop_copy_names = desktop_package_copies = None

    def original_workspace_link(entry):
        if not entry.is_symlink():
            return False
        name = entry.parent.name + "/" + entry.name if entry.parent.name.startswith("@") else entry.name
        # Sparse installs may materialize a package directory (for example its
        # node_modules) without its committed package.json. Removing this exact
        # generated link never removes the preserved workspace target.
        link = os.readlink(entry)
        sparse_target = Path(os.path.abspath(entry.parent / link))
        if (not Path(link).is_absolute() and sparse_target.parent == source/'packages'
                and not os.path.lexists(sparse_target/'package.json')):
            directory(sparse_target.parent)
            if os.path.lexists(sparse_target):
                directory(sparse_target)
                target_stamp = sparse_target.lstat()
                require(target_stamp.st_dev == source.stat().st_dev and target_stamp.st_uid == os.getuid()
                        and not target_stamp.st_mode & 0o022 and not target_stamp.st_flags,
                        'manual-sparse-workspace-target-protected')
            frozen = guards.git(source, 'show', sha+':'+str((sparse_target/'package.json').relative_to(source)),
                                timeout=10, check=False)
            if frozen.returncode or json.loads(frozen.stdout).get('name') != name or os.readlink(entry) != link:
                return False
            st = entry.lstat()
            sparse_workspace_links.append({'path':str(entry),'link':link,'dev':st.st_dev,
                                           'ino':st.st_ino,'mtimeNs':st.st_mtime_ns,'ctimeNs':st.st_ctime_ns,
                                           'packageSha256':hashlib.sha256(frozen.stdout.encode()).hexdigest()})
            return True
        try:
            target = entry.resolve(strict=True)
            if workspace_projects.get(target) == name:
                return True
            # Native package preparation can link a package's dependency to
            # this same install's original hoisted location. It is still inside
            # the selected generated payload, never another checkout's install.
            if source not in target.parents:
                return False
            relative = str(target.relative_to(source))
            if not any(relative in entries for entries in locations.values()):
                return False
            manifest = target / "package.json"
            st = manifest.lstat()
            if not stat.S_ISREG(st.st_mode) or manifest.is_symlink() or st.st_uid != os.getuid() or not 0 < st.st_size <= 1024 ** 2:
                return False
            raw = manifest.read_bytes()
            if json.loads(raw).get("name") != name:
                return False
            st = entry.lstat()
            sparse_workspace_links.append({"path": str(entry), "link": os.readlink(entry), "dev": st.st_dev,
                                           "ino": st.st_ino, "mtimeNs": st.st_mtime_ns,
                                           "ctimeNs": st.st_ctime_ns,
                                           "packageSha256": hashlib.sha256(raw).hexdigest()})
            return True
        except FileNotFoundError:
            return False
    def original_capture_backup(entry):
        if not entry.name.startswith('.ignored_'): return False
        if capture:
            cutoff = closed_at
        else:
            require(modules['packageManager'] == 'pnpm@12.6.0', 'manual-unknown-backup-producer')
            # These immutable validated-install controls follow pnpm's renamed
            # inputs. Existing task-state completion checks remain unchanged.
            cutoff = min(snapshot['metadata'][name][field]
                         for name in ('.modules.yaml','.pnpm-workspace-state-v1.json')
                         for field in ('mtimeNs','ctimeNs')) // 1000000
        row = capture_ignored_workspace(entry, source, sha, workspace_projects, cutoff, locations)
        require(row is not None, 'capture-original-workspace-backup-required')
        if not capture: row['manualTree'] = manual_backup_tree(entry, cutoff)
        require(len(ignored_workspace_packages) < 128, 'capture-ignored-package-inventory-bound')
        ignored_workspace_packages.append(row); return True
    def original_capture_rebuild_cache(entry):
        nonlocal desktop_rebuild_cache
        if not capture or closed_capture['targetId'] != 'desktop-mac' or entry != source/'packages/desktop-app/node_modules/.rebuild-cache.json':
            return False
        desktop_rebuild_cache = capture_desktop_rebuild_cache(entry, source, sha, closed_at)
        return True
    def original_capture_desktop_copy(entry):
        nonlocal desktop_copy_names, desktop_package_copies
        if (not capture or closed_capture['targetId'] != 'desktop-mac' or entry.is_symlink() or not entry.is_dir()
                or entry.parent.parent != source/'packages/desktop-app/node_modules' and entry.parent != source/'packages/desktop-app/node_modules'):
            return False
        if desktop_copy_names is None:
            desktop_copy_names, desktop_package_copies = capture_desktop_copy_producer(source, sha, closed_at)
        name = entry.parent.name+'/'+entry.name if entry.parent.name.startswith('@') else entry.name
        if name not in desktop_copy_names: return False
        row = capture_ignored_workspace(entry, source, sha, workspace_projects, closed_at, locations, materialized=True, producer_path=desktop_copy_names[name])
        require(row['producer']['resolvedDirectory'] == str(desktop_copy_names[name])
                and len(desktop_package_copies['entries']) < 512, 'capture-desktop-copy-original-input-required')
        desktop_package_copies['entries'].append(row)
        return True
    # Only top-level entries named by the original pnpm producer are disposable.
    # Unknown additions defer the entire exact plan; scoped packages are checked too.
    for target in snapshot["targets"]:
        root = Path(target["path"])
        relative = root.relative_to(source)
        known = set()
        for entries in locations.values():
            require(isinstance(entries, list), "manual-invalid-pnpm-locations")
            for location in entries:
                require(isinstance(location, str) and not Path(location).is_absolute()
                        and ".." not in Path(location).parts, "manual-pnpm-location-escape")
                location = Path(location)
                if relative in location.parents:
                    child = location.relative_to(relative).parts
                    known.add(child[0] + ("/" + child[1] if child[0].startswith("@") and len(child) > 1 else ""))
        fixed = {".bin", ".pnpm", ".modules.yaml", ".pnpm-workspace-state-v1.json"} if root == source / "node_modules" else {".bin"}
        if str((root / ".aglit-native-sharing").relative_to(source)) in native_state:
            fixed.add(".aglit-native-sharing")
        if task_state and root == source / "node_modules":
            fixed.add(".pnpm-task-run-state-v1")
        for child in root.iterdir():
            if child.name.startswith("@") and child.is_dir() and not child.is_symlink():
                members = list(child.iterdir())
                require(members and all(child.name + "/" + member.name in known or original_workspace_link(member) or original_capture_backup(member) or original_capture_desktop_copy(member)
                                        for member in members),
                        "manual-unknown-scoped-dependency-entry")
            else:
                require(child.name in fixed or child.name in known or original_workspace_link(child) or original_capture_backup(child) or original_capture_rebuild_cache(child) or original_capture_desktop_copy(child),
                        "manual-unknown-dependency-entry")
    return {"path": str(source), "head": sha, "branch": branch, **snapshot,
            "sparseWorkspaceLinks": sorted(sparse_workspace_links, key=lambda row: row["path"]),
            **({"nativeSharingState": native_state} if native_state else {}),
            **({"manualPnpmBackups":{"sourceRoot":str(source),"sourceCommit":sha,"closedAt":min(
                snapshot['metadata'][name][field] for name in ('.modules.yaml','.pnpm-workspace-state-v1.json')
                for field in ('mtimeNs','ctimeNs')) // 1000000,
                "ignoredWorkspacePackages":sorted(ignored_workspace_packages,key=lambda row:row['path'])}}
               if not capture and ignored_workspace_packages else {}),
            **({"closedCapturePnpm":{**capture,"ignoredWorkspacePackages":sorted(ignored_workspace_packages,key=lambda row:row["path"]),
                                    **({'desktopRebuildCache':desktop_rebuild_cache} if desktop_rebuild_cache else {}),
                                    **({'desktopPackageCopies':desktop_package_copies} if desktop_package_copies else {})}} if capture else {})}


def private_manual_record(path):
    initial = path.lstat()
    require(stat.S_ISREG(initial.st_mode) and not path.is_symlink(),
            "manual-private-original-record-required")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        before = os.fstat(stream.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                and before.st_uid == os.getuid() and not (before.st_mode & 0o077)
                and 0 < before.st_size <= MANUAL_RECORD_LIMIT
                and (initial.st_dev, initial.st_ino) == (before.st_dev, before.st_ino),
                "manual-private-original-record-required")
        raw = stream.read(MANUAL_RECORD_LIMIT + 1)
        after = os.fstat(stream.fileno())
        require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns)
                == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)
                and path.lstat().st_ino == before.st_ino, "manual-original-record-changed")
    return json.loads(raw), raw


def manual_source_unchanged(source, selection):
    status = guards.git(source, "status", "--porcelain=v1", "--untracked-files=normal", timeout=15).stdout
    diff = preserved_source_diff(source)
    require(hashlib.sha256(status.encode()).hexdigest() == selection["preservedSourceStatusSha256"]
            and hashlib.sha256(diff.encode()).hexdigest() == selection["preservedSourceDiffSha256"],
            "manual-preserved-source-changed")


def manual_resume_selection(repo, state, source, sha, plan_path, intent):
    """Resume an original accepted intent, never infer ownership from leftovers."""
    plan, plan_bytes = private_manual_record(plan_path)
    original, raw = private_manual_record(intent)
    require(isinstance(plan, dict) and set(plan) == {"version", "scope", "selection"}
            and plan["version"] == 1 and plan["scope"] == "explicit-manual-generated-dependencies"
            and isinstance(original, dict) and set(original) == {"state", "plan"}
            and original["state"] == "retiring" and original["plan"] == plan,
            "manual-original-retiring-intent-required")
    selection = plan["selection"]
    fields = {"path", "head", "branch", "metadata", "packageInputs", "targets",
              "preservedSourceStatusSha256", "preservedSourceDiffSha256"}
    require(isinstance(selection, dict) and fields <= set(selection) <= fields | {"sparseWorkspaceLinks", "nativeSharingState", "manualPnpmBackups"}
            and selection["path"] == str(source) and selection["head"] == sha,
            "manual-original-selection-required")
    require(manual_source_identity(repo, source, sha) == selection["branch"],
            "manual-original-recovery-branch-changed")
    manual_source_unchanged(source, selection)
    metadata = selection["metadata"]
    base_metadata = {".modules.yaml", ".pnpm-workspace-state-v1.json"}
    require(isinstance(metadata, dict) and base_metadata <= set(metadata),
            "manual-original-pnpm-evidence-required")
    task_keys = set(metadata) - base_metadata
    require(source != BOOTSTRAP_SOURCE or task_keys, "manual-original-bootstrap-task-state-required")
    if task_keys:
        prefix = ".pnpm-task-run-state-v1"
        historical = {prefix + "/" + name: digest
                      for name, digest in bootstrap_historical_pnpm_files(source).items()}
        require(set(historical) <= task_keys
                and all(metadata[key]["sha256"] == digest
                        and metadata[key]["mtimeNs"] < metadata[prefix + "/latest.json"]["mtimeNs"]
                        for key, digest in historical.items()),
                "manual-original-bootstrap-task-history-changed")
        names = sorted(key[len(prefix) + 1:] for key in task_keys if key != prefix)
        require(3 <= len(task_keys) <= 67 and {prefix, prefix + "/latest.json"} <= task_keys
                and all(key == prefix or key == prefix + "/latest.json" or key in historical
                        or re.fullmatch(re.escape(prefix) + r"/[a-f0-9]{64}\.[A-Za-z0-9_-]{1,128}\.finished", key)
                        and metadata[key]["sha256"] == hashlib.sha256(b"").hexdigest() for key in task_keys)
                and metadata[prefix]["sha256"] == hashlib.sha256(json.dumps(names).encode()).hexdigest(),
                "manual-original-pnpm-task-evidence-invalid")
    for stamp in metadata.values():
        require(isinstance(stamp, dict) and set(stamp) == {"sha256", "dev", "ino", "mtimeNs", "ctimeNs"}
                and isinstance(stamp["sha256"], str) and re.fullmatch(r"[a-f0-9]{64}", stamp["sha256"])
                and all(type(stamp[k]) is int and stamp[k] > 0 for k in ("dev", "ino", "mtimeNs", "ctimeNs")),
                "manual-original-pnpm-evidence-invalid")
    inputs = selection["packageInputs"]
    require(isinstance(inputs, dict) and 4 <= len(inputs) <= 256
            and {str(source / n) for n in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc")} <= set(inputs),
            "manual-original-package-inputs-required")
    for name, digest in inputs.items():
        path = Path(name)
        relative = path.relative_to(source)
        require(relative.parts in [(n,) for n in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc")]
                or len(relative.parts) == 3 and relative.parts[0] == "packages"
                and relative.parts[-1] == "package.json", "manual-original-input-outside-source")
        directory(path.parent)
        st = path.lstat()
        require(stat.S_ISREG(st.st_mode) and not path.is_symlink() and st.st_uid == os.getuid()
                and 0 < st.st_size <= 32 * 1024 ** 2 and isinstance(digest, str)
                and re.fullmatch(r"[a-f0-9]{64}", digest), "manual-original-input-protected")
        value = path.read_bytes()
        require(hashlib.sha256(value).hexdigest() == digest
                and value.decode().rstrip("\n") == guards.git(source, "show", sha + ":" + str(relative), timeout=10).stdout.rstrip("\n"),
                "manual-original-input-changed")
    targets = selection["targets"]
    require(isinstance(targets, list) and 1 <= len(targets) <= 128,
            "manual-original-targets-required")
    seen, present = set(), False
    for target in targets:
        require(isinstance(target, dict) and set(target) == {"path", "dev", "ino", "mtimeNs", "ctimeNs"},
                "manual-original-target-identity-required")
        path = Path(target["path"])
        relative = path.relative_to(source)
        require(relative.parts == ("node_modules",) or len(relative.parts) == 3
                and relative.parts[0] == "packages" and relative.parts[-1] == "node_modules",
                "manual-original-target-outside-generated-dependencies")
        require(str(path) not in seen and str(path.parent / "package.json") in inputs
                and all(type(target[k]) is int and target[k] > 0 for k in ("dev", "ino", "mtimeNs", "ctimeNs"))
                and target["dev"] == source.stat().st_dev == metadata[".modules.yaml"]["dev"],
                "manual-original-target-invalid")
        seen.add(str(path))
        directory(path.parent)
        if os.path.lexists(path):
            present = True
            directory(path)
            st = path.lstat()
            require(st.st_uid == os.getuid() and (st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns)
                    == (target["dev"], target["ino"], target["mtimeNs"], target["ctimeNs"]),
                    "manual-interrupted-target-changed-protected")
        else:
            require(not present, "manual-target-absence-is-not-original-deletion-prefix")
    require(targets[0]["path"] == str(source / "node_modules"), "manual-original-root-target-required")
    validate_manual_native_sharing_state(selection, source, sha)
    validate_manual_backup_context(selection, source, sha)
    progress_path = intent.with_name(intent.stem + "-progress.json")
    if os.path.lexists(progress_path):
        progress, _ = private_manual_record(progress_path)
        require(isinstance(progress, dict) and set(progress) == {"version", "planSha256", "deletingTarget"}
                and progress["version"] == 1 and progress["planSha256"] == hashlib.sha256(plan_bytes).hexdigest(),
                "manual-original-deletion-progress-required")
        deleting = progress["deletingTarget"]
        require(deleting is None or isinstance(deleting, str) and deleting in seen,
                "manual-original-progress-target-invalid")
        require(deleting is None or not os.path.lexists(deleting),
                "manual-partially-removed-target-protected")
    else:
        # Older collectors did not journal each rmtree. A terminal guard error
        # proves their in-process rmtree returned; a killed/failed removal does
        # not. Never infer a safe boundary solely from a directory's timestamps.
        entries = list(intent.parent.iterdir())
        require(len(entries) <= 512, "manual-original-result-inventory-bound")
        boundary = False
        for file in entries:
            if file.suffix != ".json" or not file.stem.isdigit():
                continue
            result, _ = private_manual_record(file)
            if (isinstance(result, dict) and result.get("intentPath") == str(intent)
                    and result.get("path") == str(source) and result.get("head") == sha
                    and result.get("scope") == plan["scope"] and not result.get("resumed")
                    and result.get("action") == "interrupted-manual-dependency-retirement"
                    and result.get("errorCategory") in {"RuntimeError", "ValueError", "TimeoutExpired"}
                    and int(file.stem) >= intent.stat().st_mtime_ns):
                boundary = True
        require(boundary, "manual-original-guard-boundary-unproven")
    if os.path.lexists(source / "node_modules"):
        require(manual_inspect(repo, state, source, sha) == selection,
                "manual-original-unstarted-selection-changed")
    return plan, raw


def manual_record_atomic(path, value):
    temporary = path.with_name(path.name + "." + str(time.time_ns()) + ".tmp")
    with open(temporary, "x", opener=lambda file, flags: os.open(file, flags, 0o600)) as stream:
        json.dump(value, stream); stream.flush(); os.fsync(stream.fileno())
    os.replace(temporary, path)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def manual_deletion_progress(intent, plan_path, deleting):
    _, plan_bytes = private_manual_record(plan_path)
    manual_record_atomic(intent.with_name(intent.stem + "-progress.json"),
                         {"version": 1, "planSha256": hashlib.sha256(plan_bytes).hexdigest(),
                          "deletingTarget": str(deleting) if deleting is not None else None})


def resume_manual_dependencies(args, plan_path, intent, ledger, record):
    source, sha = args.manual_worktree, args.expected_head
    plan, original = manual_resume_selection(args.repo, args.state_directory, source, sha, plan_path, intent)
    digest = hashlib.sha256(original).hexdigest()
    backup = ledger / (intent.stem + "-original-" + digest + ".json")
    if not os.path.lexists(backup):
        with open(backup, "xb", opener=lambda file, flags: os.open(file, flags, 0o600)) as out:
            out.write(original); out.flush(); os.fsync(out.fileno())
    require(private_manual_record(backup)[1] == original, "manual-original-intent-backup-changed")
    receipt = ledger / (intent.stem + "-resume-" + str(time.time_ns()) + ".json")
    progress = {"state": "retiring", "originalIntentSha256": digest, "originalIntentBackup": str(backup),
                "planPath": str(plan_path), "removedTargets": []}
    manual_record_atomic(receipt, progress)
    record.update(intentPath=str(intent), recoveryReceiptPath=str(receipt), resumed=True)
    selection = plan["selection"]
    for target in selection["targets"]:
        path = Path(target["path"])
        require_legacy_guard(args.state_directory, "idle-manual-worktree-dependency-retention")
        scoped_manual_references(source)
        require(private_manual_record(intent)[1] == original, "manual-original-intent-changed")
        if os.path.lexists(path):
            directory(path)
            st = path.lstat()
            require(st.st_uid == os.getuid() and (st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns)
                    == (target["dev"], target["ino"], target["mtimeNs"], target["ctimeNs"]),
                    "manual-interrupted-target-changed-protected")
            recheck_manual_native_sharing_target(selection, source, sha, target)
            recheck_capture_pnpm_entries(selection, source, target, progress['removedTargets'])
            manual_deletion_progress(intent, plan_path, path)
            shutil.rmtree(path)
        require(not os.path.lexists(path), "manual-original-target-removal-unconfirmed")
        manual_deletion_progress(intent, plan_path, None)
        progress["removedTargets"].append(str(path))
        manual_record_atomic(receipt, progress)
    require_legacy_guard(args.state_directory, "idle-manual-worktree-dependency-retention")
    require(manual_source_identity(args.repo, source, sha) == selection["branch"],
            "manual-original-recovery-branch-changed")
    manual_source_unchanged(source, selection)
    require(private_manual_record(intent)[1] == original, "manual-original-intent-changed")
    manual_record_atomic(intent, {"state": "completed", "plan": plan})
    progress["state"] = "completed"
    manual_record_atomic(receipt, progress)
    record.update(action="retired-manual-generated-dependencies", selection=selection, planPath=str(plan_path))


def manual_main(args):
    """Explicit generated-only operator selection; never assert failed-job authority."""
    require(args.owner_observation is None and not args.legacy_dependencies_only
            and args.expected_head and re.fullmatch(r"[a-f0-9]{40}", args.expected_head),
            "manual-selection-rejects-job-authority-or-unknown-head")
    state, source, sha = args.state_directory, args.manual_worktree, args.expected_head
    require_legacy_guard(state, "idle-manual-worktree-dependency-retention")
    ledger = state / "manual-worktree-dependency-retention"
    require(not os.path.lexists(ledger) or ledger.is_dir() and not ledger.is_symlink(), "manual-invalid-ledger")
    ledger.mkdir(mode=0o700, exist_ok=True)
    ledger_stat = ledger.lstat()
    require(ledger_stat.st_uid == os.getuid() and not (ledger_stat.st_mode & 0o077),
            "manual-private-owned-ledger-required")
    require(shutil.rmtree.avoids_symlink_attacks, "manual-fd-safe-removal-required")
    identity = hashlib.sha256(str(source).encode()).hexdigest()
    plan_path, intent = ledger / (identity + "-plan.json"), ledger / (identity + "-intent.json")
    fd = os.open(ledger / ".lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        before = free_bytes(state)
        record = {"action": "keep", "scope": "explicit-manual-generated-dependencies", "path": str(source), "head": sha}
        try:
            # An explicit network refresh needs the worktree collector's bounded
            # fetch window, rather than the short local-metadata query timeout.
            guards.git(args.repo, "fetch", "origin", "master", timeout=120)
            if os.path.lexists(intent):
                if args.apply:
                    resume_manual_dependencies(args, plan_path, intent, ledger, record)
                else:
                    plan, _ = manual_resume_selection(args.repo, state, source, sha, plan_path, intent)
                    record.update(action="would-retire-manual-generated-dependencies", selection=plan["selection"],
                                  planPath=str(plan_path), intentPath=str(intent), resumed=True)
                record.update(freeBytesBefore=before, freeBytesAfter=free_bytes(state))
                record["netFreeBytes"] = record["freeBytesAfter"] - before
                with open(ledger / (str(time.time_ns()) + ".json"), "x", opener=lambda file, flags: os.open(file, flags, 0o600)) as out:
                    json.dump(record, out); out.flush(); os.fsync(out.fileno())
                print(json.dumps(record, sort_keys=True))
                return 0
            selection = manual_inspect(args.repo, state, source, sha)
            plan = {"version": 1, "scope": record["scope"], "selection": selection}
            require(len(json.dumps({"state": "retiring", "plan": plan}).encode()) <= MANUAL_RECORD_LIMIT,
                    "manual-native-sharing-plan-bound")
            if args.apply:
                st = plan_path.lstat()
                require(stat.S_ISREG(st.st_mode) and not plan_path.is_symlink() and st.st_nlink == 1
                        and st.st_uid == os.getuid() and not (st.st_mode & 0o077) and st.st_size <= MANUAL_RECORD_LIMIT,
                        "manual-private-original-plan-required")
                require(json.loads(plan_path.read_text()) == plan, "manual-selection-differs-from-reviewed-plan")
                require(not os.path.lexists(intent), "manual-prior-intent-protected")
                require(not os.path.lexists(intent.with_name(intent.stem + "-progress.json")),
                        "manual-prior-deletion-progress-protected")
                require_legacy_guard(state, "idle-manual-worktree-dependency-retention")
                require(manual_inspect(args.repo, state, source, sha) == selection, "manual-selection-changed")
                with open(intent, "x", opener=lambda file, flags: os.open(file, flags, 0o600)) as out:
                    json.dump({"state": "retiring", "plan": plan}, out); out.flush(); os.fsync(out.fileno())
                directory_fd = os.open(ledger, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)
                record["intentPath"] = str(intent)
                retired_roots = []
                for target in selection["targets"]:
                    require_legacy_guard(state, "idle-manual-worktree-dependency-retention")
                    scoped_manual_references(source)
                    directory(source)
                    path = Path(target["path"])
                    directory(path)
                    st = path.lstat()
                    require(not path.is_symlink() and st.st_dev == target["dev"] and st.st_ino == target["ino"]
                            and st.st_mtime_ns == target["mtimeNs"] and st.st_ctime_ns == target["ctimeNs"],
                            "manual-dependency-root-changed-after-intent")
                    recheck_manual_native_sharing_target(selection, source, sha, target)
                    recheck_capture_pnpm_entries(selection, source, target, retired_roots)
                    manual_deletion_progress(intent, plan_path, path)
                    shutil.rmtree(path)
                    require(not os.path.lexists(path), "manual-original-target-removal-unconfirmed")
                    manual_deletion_progress(intent, plan_path, None)
                    retired_roots.append(str(path))
                status = guards.git(source, "status", "--porcelain=v1", "--untracked-files=normal", timeout=15).stdout
                diff = preserved_source_diff(source)
                require(hashlib.sha256(status.encode()).hexdigest() == selection["preservedSourceStatusSha256"]
                        and hashlib.sha256(diff.encode()).hexdigest() == selection["preservedSourceDiffSha256"]
                        and guards.git(args.repo, "rev-parse", "--verify", selection["branch"]).stdout.strip() == sha
                        and source.is_dir(), "manual-preserved-source-or-reference-changed")
                with intent.open("w") as out:
                    json.dump({"state": "completed", "plan": plan}, out); out.flush(); os.fsync(out.fileno())
                record["action"] = "retired-manual-generated-dependencies"
            else:
                temporary = ledger / (plan_path.name + "." + str(time.time_ns()) + ".tmp")
                with open(temporary, "x", opener=lambda file, flags: os.open(file, flags, 0o600)) as out:
                    json.dump(plan, out); out.flush(); os.fsync(out.fileno())
                os.replace(temporary, plan_path)
                record["action"] = "would-retire-manual-generated-dependencies"
            record.update(selection=selection, planPath=str(plan_path))
        except Exception as error:
            record.update(action="interrupted-manual-dependency-retirement" if record.get("intentPath") else "keep",
                          reason=str(error) if isinstance(error, ValueError) else "manual-guard-unavailable",
                          errorCategory=type(error).__name__)
            if isinstance(error, subprocess.TimeoutExpired):
                record["guardExecutable"] = Path(error.cmd[0]).name
                record["guardTimeoutSeconds"] = error.timeout
        record.update(freeBytesBefore=before, freeBytesAfter=free_bytes(state))
        record["netFreeBytes"] = record["freeBytesAfter"] - before
        with open(ledger / (str(time.time_ns()) + ".json"), "x", opener=lambda file, flags: os.open(file, flags, 0o600)) as out:
            json.dump(record, out); out.flush(); os.fsync(out.fileno())
        print(json.dumps(record, sort_keys=True))
        return 0 if record["action"] in ("would-retire-manual-generated-dependencies", "retired-manual-generated-dependencies") else 1


def ignored_disposable(source, name):
    # Failed dependency-only candidates are the narrow first supported scope.
    # Do not inherit the general pruner's wider build-output allowlist.
    parts = Path(name.rstrip("/")).parts
    if parts == ("node_modules",) or (
            len(parts) == 3 and parts[0] == "packages" and parts[2] == "node_modules"):
        return True
    if name == MARKER:
        marker = source / name
        st = marker.lstat()
        return (stat.S_ISREG(st.st_mode) and st.st_nlink == 1
                and st.st_size == len(MARKER_BYTES) and marker.read_bytes() == MARKER_BYTES)
    return False


def inspect(repo, state, observation, refs):
    job, sha = observation["jobId"], observation["sha"]
    root, source = state / "candidates" / job, state / "candidates" / job / "source"
    for path in (state, state / "candidates", root, source):
        directory(path)
    # No candidate payload (sealed or unsealed), archives, manifests or unknown siblings.
    require(sorted(p.name for p in root.iterdir()) == ["source"], "candidate-has-payload-or-unknown-content")
    for container in ("admitted-releases", "release-admissions"):
        parent = state / container
        if os.path.lexists(parent):
            directory(parent)
            require(not os.path.lexists(parent / job), "candidate-has-release-admission")
    entry = next((entry for entry in guards.worktrees(repo)
                  if entry["worktree"] == str(source)), None)
    branch = "refs/heads/codex/pipeline-candidate-" + job
    require(entry and "locked" not in entry and "prunable" not in entry
            and entry.get("branch") == branch and entry.get("HEAD") == sha,
            "registration-lock-branch-or-head-mismatch")
    require((source / ".git").is_file() and not (source / ".git").is_symlink(),
            "not-a-linked-source-worktree")
    require(guards.git(source, "rev-parse", "HEAD").stdout.strip() == sha,
            "source-head-changed")
    require(guards.git(repo, "rev-parse", "--verify", branch).stdout.strip() == sha,
            "candidate-recovery-branch-changed")
    require(guards.merged(repo, sha) == "origin/master", "source-not-in-fetched-master")
    require(not guards.git(source, "status", "--porcelain=v1",
                           "--untracked-files=all", timeout=15).stdout,
            "dirty-staged-or-untracked-source")
    ignored = guards.git(source, "ls-files", "--others", "--ignored",
                         "--exclude-standard", "--directory", "-z", timeout=15).stdout.split("\0")
    ignored = [name for name in ignored if name]
    require(all(ignored_disposable(source, name) for name in ignored),
            "protected-or-unknown-ignored-content")
    require(not guards.is_referenced(refs, root) and not any(
        label + job in refs for label in (
            "pipeline-build-", "pipeline-dependencies-", "pipeline-deploy-", "pipeline-cleanup-")),
        "live-candidate-path-or-job-reference")
    return {"path": str(source), "jobId": job, "head": sha, "branch": branch,
            "ignoredDependencyRoots": sum(name.rstrip("/").endswith("node_modules") for name in ignored),
            "registration": entry}


def free_bytes(path):
    sample = os.statvfs(path)
    return sample.f_bavail * sample.f_frsize


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--state-directory", type=Path, required=True)
    parser.add_argument("--owner-observation", type=Path)
    parser.add_argument("--manual-worktree", type=Path)
    parser.add_argument("--expected-head")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--legacy-dependencies-only", action="store_true",
                        help="Retire only proven generated dependencies in the original legacy source; preserve dirty source")
    args = parser.parse_args()
    require(sys.platform == "darwin", "complete-native-guards-currently-require-macos")
    # Bound native queries without inheriting launchd's stalled background I/O
    # role; retain (or lower) this collector's own CPU scheduling priority.
    os.setpriority(os.PRIO_PROCESS, 0, max(15, os.getpriority(os.PRIO_PROCESS, 0)))
    os.setpriority(4, 0, 0)
    for p in (args.repo, args.state_directory):
        require(p.is_absolute(), "absolute-path-required")
        directory(p)
    if args.manual_worktree:
        return manual_main(args)
    require(args.owner_observation is not None and args.expected_head is None, "original-owner-observation-required")
    observation, observation_digest = proof(args.owner_observation, args.legacy_dependencies_only)
    inspect_source = legacy_inspect if args.legacy_dependencies_only else inspect
    if args.legacy_dependencies_only:
        require_legacy_guard(args.state_directory)
    ledger_dir = args.state_directory / "failed-candidate-retention"
    require(not os.path.lexists(ledger_dir) or
            ledger_dir.is_dir() and not ledger_dir.is_symlink(),
            "invalid-retention-ledger-directory")
    ledger_dir.mkdir(mode=0o700, exist_ok=True)
    directory(ledger_dir)
    lock_fd = os.open(ledger_dir / ".lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        record = {"observedAt": time.time(), "action": "keep", "jobId": observation["jobId"],
                  "ownerEvidence": observation["evidence"], "ownerObservedAt": observation["observedAt"],
                  "ownerObservationSha256": observation_digest}
        before = free_bytes(args.state_directory)
        try:
            if not args.legacy_dependencies_only:
                guards.git(args.repo, "fetch", "origin", "master", timeout=15)
            record.update(inspect_source(args.repo, args.state_directory, observation,
                                  guards.runtime_references()))
            if args.legacy_dependencies_only:
                plan_path = ledger_dir / (observation["jobId"] + "-legacy-dependency-plan.json")
                plan = {"version": 1, "jobId": observation["jobId"], "source": observation["sha"],
                        "failedUpdatedAt": observation["failedUpdatedAt"],
                        "plan": {key: record[key] for key in ("path", "jobId", "head", "branch", "metadata",
                                  "packageInputs", "targets", "preservedSourceStatusSha256", "preservedSourceDiffSha256")}}
                if args.apply:
                    st = plan_path.lstat()
                    require(stat.S_ISREG(st.st_mode) and not plan_path.is_symlink() and st.st_nlink == 1
                            and st.st_uid == os.getuid() and not (st.st_mode & 0o077) and st.st_size <= 65536,
                            "original-private-legacy-plan-required")
                    require(json.loads(plan_path.read_text()) == plan, "legacy-target-differs-from-reviewed-plan")
                else:
                    temporary = ledger_dir / (plan_path.name + "." + str(time.time_ns()) + ".tmp")
                    with open(temporary, "x", opener=lambda file, flags: os.open(file, flags, 0o600)) as out:
                        json.dump(plan, out)
                        out.flush()
                        os.fsync(out.fileno())
                    os.replace(temporary, plan_path)
                record["planPath"] = str(plan_path)
            record["action"] = "would-retire-legacy-dependencies" if args.legacy_dependencies_only else "would-remove"
            if args.apply:
                fresh, digest = proof(args.owner_observation, args.legacy_dependencies_only)
                require(digest == observation_digest and fresh == observation,
                        "owner-observation-changed")
                if args.legacy_dependencies_only:
                    require_legacy_guard(args.state_directory)
                latest = inspect_source(args.repo, args.state_directory, fresh, guards.runtime_references())
                require(latest == {key: record[key] for key in latest},
                        "candidate-changed-during-inspection")
                final_owner, final_digest = proof(args.owner_observation, args.legacy_dependencies_only)
                require(final_owner == observation and final_digest == observation_digest,
                        "owner-observation-changed")
                if args.legacy_dependencies_only:
                    intent = ledger_dir / (observation["jobId"] + "-legacy-dependency-intent.json")
                    require(not os.path.lexists(intent), "prior-legacy-retirement-intent-is-protected")
                    with open(intent, "x", opener=lambda file, flags: os.open(file, flags, 0o600)) as out:
                        json.dump({"version": 1, "state": "retiring", "observation": observation, "plan": latest}, out)
                        out.flush()
                        os.fsync(out.fileno())
                    directory_fd = os.open(ledger_dir, os.O_RDONLY | os.O_DIRECTORY)
                    try:
                        os.fsync(directory_fd)
                    finally:
                        os.close(directory_fd)
                    record["intentPath"] = str(intent)
                    for target in latest["targets"]:
                        path = Path(target["path"])
                        st = path.lstat()
                        require(not path.is_symlink() and st.st_dev == target["dev"] and st.st_ino == target["ino"]
                                and st.st_mtime_ns == target["mtimeNs"] and st.st_ctime_ns == target["ctimeNs"],
                                "legacy-dependency-root-changed-after-intent")
                        shutil.rmtree(path)
                    require(Path(latest["path"]).is_dir(), "original-source-was-not-preserved")
                    status = guards.git(Path(latest["path"]), "status", "--porcelain=v1", "--untracked-files=normal", timeout=15).stdout
                    require(hashlib.sha256(status.encode()).hexdigest() == latest["preservedSourceStatusSha256"],
                            "preserved-source-status-changed")
                    diff = preserved_source_diff(Path(latest["path"]))
                    require(hashlib.sha256(diff.encode()).hexdigest() == latest["preservedSourceDiffSha256"],
                            "preserved-source-content-changed")
                    record["action"] = "retired-legacy-dependencies"
                    with intent.open("w") as out:
                        json.dump({"version": 1, "state": "completed", "observation": observation, "plan": latest}, out)
                        out.flush()
                        os.fsync(out.fileno())
                else:
                    # Git performs the final source/registration check; never force.
                    guards.git(args.repo, "worktree", "remove", "--", latest["path"], timeout=180)
                    require(not Path(latest["path"]).exists(), "source-removal-incomplete")
                require(guards.git(args.repo, "rev-parse", "--verify", latest["branch"]).stdout.strip()
                        == latest["head"], "recovery-branch-verification-failed")
                if not args.legacy_dependencies_only:
                    record["action"] = "removed"
                # Keep the now-empty candidate directory and all source recovery refs.
        except Exception as error:
            record.update(action="interrupted-legacy-dependency-retirement" if record.get("intentPath") else "keep", reason=str(error) if isinstance(error, ValueError)
                          else "guard-or-removal-unavailable")
            if isinstance(error, guards.ReferenceInventoryUnavailable):
                record["deferredDetail"] = error.detail
            if not isinstance(error, ValueError):
                record["errorCategory"] = type(error).__name__
        record.pop("registration", None)
        record.update(freeBytesBefore=before, freeBytesAfter=free_bytes(args.state_directory))
        record["netFreeBytes"] = record["freeBytesAfter"] - before
        filename = ledger_dir / (str(time.time_ns()) + "-" + observation["jobId"] + ".json")
        with filename.open("x") as out:
            json.dump(record, out, sort_keys=True)
            out.flush()
            os.fsync(out.fileno())
        print(json.dumps(record, sort_keys=True))
        return 0 if record["action"] in ("would-remove", "removed", "would-retire-legacy-dependencies", "retired-legacy-dependencies") else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({"action": "keep", "reason": str(error) if isinstance(error, ValueError)
                          else "collector-unavailable", "errorCategory": type(error).__name__}))
        raise SystemExit(1)
