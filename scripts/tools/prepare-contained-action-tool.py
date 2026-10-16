#!/usr/bin/env python3
"""Derive a candidate by omitting explicitly reviewed unused files.

Never installs or executes the tool. Every retained byte/mode is preserved.
The unchanged scoped updater must admit the complete result in dry-run mode.
An omission remains a source-review decision, not proof of runtime reachability.
"""
import argparse
import hashlib
import io
import json
import pathlib
import re
import subprocess
import tarfile
import tempfile

def sha(data):
    return hashlib.sha256(data).hexdigest()

def safe(name):
    if (not name or any(p in ("", ".", "..") for p in name.split("/"))
            or "\\" in name or ":" in name or any(ord(c) < 32 for c in name)):
        raise ValueError(f"Unsafe artifact path: {name!r}")
    return name

def prepare(args):
    original = pathlib.Path(args.archive).read_bytes()
    if not re.fullmatch("[a-f0-9]{64}", args.archive_sha256) or sha(original) != args.archive_sha256:
        raise ValueError("Reviewed archive preimage changed")
    prefix = safe(args.omit_prefix.rstrip("/")) + "/"
    files = {}
    total = 0
    with tarfile.open(fileobj=io.BytesIO(original), mode="r:*") as archive:
        for member in archive:
            name = safe(member.name)
            if not member.isfile() or name in files or member.mode & ~0o777:
                raise ValueError(f"Duplicate, special or unsafe member: {name}")
            total += member.size
            if len(files) >= 4096 or member.size > 32 * 1024 * 1024 or total > 128 * 1024 * 1024:
                raise ValueError("Artifact exceeds bounded size")
            files[name] = (archive.extractfile(member).read(), member.mode)
    for name in files:
        if any(str(p) in files for p in pathlib.PurePosixPath(name).parents if str(p) != "."):
            raise ValueError(f"File/directory collision: {name}")
    removed = {name: value for name, value in files.items() if name.startswith(prefix)}
    if not removed:
        raise ValueError("Reviewed omission prefix has no files")
    kept = {name: value for name, value in files.items() if name not in removed}
    if any(name not in kept for name in ("main.js", "metadata.json", "package.json")):
        raise ValueError("Cannot omit root entry, metadata or module boundary")
    receipt_name = "contained-provenance.json"
    if receipt_name in files:
        raise ValueError("Candidate already has contained provenance")
    updater = pathlib.Path(__file__).resolve().with_name("refresh-installed-action-tool.cjs")
    helper = updater.parents[2] / "packages/desktop-app/api/src/services/tool/action-tools-content-refresh.cjs"
    preimages = {str(p): sha(p.read_bytes()) for p in (updater, helper)}
    with tempfile.TemporaryDirectory(prefix="aglit-contained-candidate-") as temporary:
        root = pathlib.Path(temporary).resolve()
        source = root / "candidate"
        source.mkdir()
        for name, (data, mode) in kept.items():
            file = source / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
            file.chmod(mode)
        user_data = root / "never-created-user-data"
        command = [args.node, str(updater), f"--source-tool={source}",
                   f"--user-data={user_data}", f"--package={args.package}",
                   f"--tool={args.tool}", f"--provenance={args.provenance}"]
        result = subprocess.run(command, text=True, capture_output=True, timeout=30)
        validation = dict(command=command, exit=result.returncode,
                          stdout=result.stdout, stderr=result.stderr,
                          userDataCreated=user_data.exists())
        if result.returncode or user_data.exists():
            raise ValueError("Contained candidate rejected: " + json.dumps(validation))
        report = json.loads(result.stdout)
        if report.get("applied") is not False or report.get("conflicts") != []:
            raise ValueError("Unexpected dry-run result")
    if any(sha(pathlib.Path(p).read_bytes()) != digest for p, digest in preimages.items()):
        raise ValueError("Validator changed during preparation")
    receipt = dict(format=1, kind="contained-action-tool-candidate",
                   parentArchiveSha256=args.archive_sha256,
                   provenance=args.provenance, omitPrefix=prefix,
                   removed={n: dict(sha256=sha(d), mode=m) for n, (d, m) in sorted(removed.items())},
                   retained={n: dict(sha256=sha(d), mode=m) for n, (d, m) in sorted(kept.items())},
                   validatorPreimages={pathlib.Path(p).name: digest for p, digest in preimages.items()},
                   validation=dict(exit=validation['exit'], applied=report['applied'],
                                   conflicts=report['conflicts'], userDataCreated=False),
                   acceptance="offline candidate only; source review and product acceptance required")
    kept[receipt_name] = ((json.dumps(receipt, sort_keys=True, indent=2) + "\n").encode(), 0o644)
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name, (data, mode) in sorted(kept.items()):
            member = tarfile.TarInfo(name)
            member.size, member.mode = len(data), mode
            member.uid = member.gid = member.mtime = 0
            archive.addfile(member, io.BytesIO(data))
    output = pathlib.Path(args.output)
    if not output.parent.is_dir() or output.parent.resolve() != output.parent.absolute():
        raise ValueError("Output parent must be a canonical real directory")
    with output.open("xb") as stream:
        stream.write(buffer.getvalue())
    print(json.dumps(dict(candidate=str(output), sha256=sha(buffer.getvalue()),
                          retained=len(kept)-1, removed=len(removed),
                          validation=validation), sort_keys=True))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "archive-sha256", "omit-prefix", "output", "tool", "provenance"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--package", choices=("tools", "app-tools", "device-tools"), default="tools")
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    if not re.fullmatch("custom_[a-zA-Z0-9_-]+", args.tool):
        raise ValueError("Select one custom tool")
    prepare(args)

if __name__ == "__main__":
    main()
