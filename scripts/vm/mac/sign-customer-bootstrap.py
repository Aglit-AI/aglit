#!/usr/bin/python3
"""Plan-default, source-pinned public bootstrap signing. Root owns execution."""
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import resource
import signal
import stat
import struct
import sys
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SCHEMA = HERE / "customer-bootstrap-signing.schema.json"
PREREQUISITE = HERE / "install-customer-factory-offline.py"
PREREQUISITE_SHA = "21aeaea2d02f8fe574a8dffb797f77098e1379d8f0aa7526d78e912844cdd70b"
COMPILE_SOURCE = "50d773a69276c4f04cf6e2b0718bf5bf9066a4bf"
COMPILE_RECEIPT_SHA = "7317c46799b0efe003717f69a59f7d936a39c86ef0741e7f49a46173fbc225f4"
WORKER_SHA = "619f315f6c51e79c30fba4b72d1ad5dfcbbb15e2331e74e0e8a2b38fdbcb7c0d"
AGENT_SHA = "8bbbffe09d207164cbabc06a2b2f5085e041290e75247d28db0a0e1fa852646e"
WORKER_PREFIX = "bd2517229cd1bab623351b369b97762f563b343aabb172bc2e5fc0756d260205"
SOURCE_HASHES = {
    "customer-guest-pristine-enrollment.swift": "4beb0f1dd0b0a6672544cb4f1ddac908e60db9b56258302245b0397bc5552d87",
    "customer-guest-pristine-enrollment-native.swift": "30c674796667d6e5dac3b5a75f474ac4c019f9feb3a6a9427139c7df87069ee2",
    "customer-guest-pristine-enrollment.schema.json": "c181c89a8083b82921129c13437cd17bb466247a7ae22bfb8265e286a604721e",
}
PACKET_HASHES = {**SOURCE_HASHES, "compilation-receipt.json": COMPILE_RECEIPT_SHA,
                 "customer-guest-enrollment": WORKER_SHA, "tart-guest-agent": AGENT_SHA}
BUILD_ROOT = Path("/Users/admin/.aglit-ai/builds/customer-mac-pristine-signing-50d-20261014")
PIPELINE = "/Users/admin/.aglit-ai/builds/pipeline"
UNLOCK = Path("/private/tmp/aglit-final-keychain-stdin-unlock-5ceb.py")
UNLOCK_SHA = "44b74925a9fb73c244ebd76d0bcc91b38ebfe415b0581c3da506c7bf709c4d4f"
IDENTITY = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"
REQUIREMENT = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "' + IDENTITY + '"'
BASE_ENV = {"PATH": "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": "/Users/admin",
            "USER": "admin", "LOGNAME": "admin", "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8",
            "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_NO_LAZY_FETCH": "1", "GIT_OPTIONAL_LOCKS": "0"}
QUEUE_KEYS = ("AGLIT_DEPLOY_WORK_DIR", "AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID", "AGLIT_LOW_RESOURCE_LOCK_ROOT",
              "AGLIT_LOW_RESOURCE_ACTIVE", "AGLIT_LOW_RESOURCE_LEASE_HELD", "AGLIT_LOW_RESOURCE_SERIALIZE",
              "AGLIT_LOW_RESOURCE_NICE", "TMPDIR")
READY_FALSE = {"executed": False, "installed": False, "notarized": False, "factoryBooted": False,
               "firstGuiLoginVerified": False, "postLoginVolumeOwnershipVerified": False,
               "runtimeReady": False, "distributionEligible": False}
stage = "input"
category = "guard"
ns = None
custody = None
progress = None
progress_identity = None
progress_path = None


def need(value, reason="guard"):
    global category
    if not value:
        category = reason
        raise ValueError("guard")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def pairs(items):
    result = {}
    for key, value in items:
        need(key not in result, "schema")
        result[key] = value
    return result


def parse(raw):
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _value: need(False, "schema"))


def validate(value, contract):
    need(type(value) is dict and set(value) == set(contract["required"]), "schema")
    for key, rule in contract["properties"].items():
        item = value[key]
        if "const" in rule:
            need(type(item) is type(rule["const"]) and item == rule["const"], "schema")
        elif rule.get("type") == "string":
            need(type(item) is str and re.fullmatch(rule["pattern"], item) is not None, "schema")
        elif rule.get("type") == "integer":
            need(type(item) is int and item >= rule.get("minimum", 0), "schema")
        elif rule.get("type") == "object":
            validate(item, rule)
        else:
            need(False, "schema")


def interrupt(_number, _frame):
    if ns is not None:
        ns["ABORTED"] = True


def source_bytes(file, maximum):
    # Used before importing the reviewed public verifier definitions. No other
    # source, configuration, user profile or authentication file is imported.
    info = os.lstat(file)
    need(stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid()) and info.st_nlink == 1 and
         not info.st_mode & 0o022 and 0 < info.st_size <= maximum and os.path.realpath(file) == str(file), "source")
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        stamp = lambda value: (value.st_dev, value.st_ino, value.st_uid, value.st_gid, value.st_mode,
                               value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
        need(stamp(os.fstat(fd)) == stamp(info), "source")
        raw = os.read(fd, maximum + 1)
        need(len(raw) == info.st_size and stamp(os.fstat(fd)) == stamp(info) == stamp(os.lstat(file)), "source")
        return raw
    finally:
        os.close(fd)


def native(args, seconds=30, merge=False):
    return ns["command"](args, seconds=seconds, merge_stderr=merge)


def held_bytes(file, maximum=128 * 1024 ** 2):
    return ns["read"](custody.hold(file, maximum=maximum), maximum)


def copy_new(parent, name, raw, mode):
    folder = custody.hold(parent, directory=True)
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode, dir_fd=folder)
    try:
        os.fchmod(fd, mode)
        view = memoryview(raw)
        while view:
            ns["interrupted"]()
            count = os.write(fd, view)
            need(count > 0, "custody")
            view = view[count:]
        os.fsync(fd)
    finally:
        os.close(fd)
    os.fsync(folder)
    need(sha(held_bytes(parent / name)) == sha(raw), "custody")


def ledger_check():
    fields = lambda value: (value.st_dev, value.st_ino, value.st_uid, value.st_gid, value.st_mode, value.st_nlink)
    a, b = os.fstat(progress), os.lstat(progress_path)
    need(fields(a) == fields(b) == progress_identity and a.st_size <= 65536, "progress")


def emit(value, name, contracts):
    validate(value, contracts["$defs"][name])
    ledger_check()
    raw = (json.dumps(value, separators=(",", ":"), sort_keys=True) + "\n").encode()
    need(len(raw) <= 32768 and os.fstat(progress).st_size + len(raw) <= 65536, "progress")
    view = memoryview(raw)
    while view:
        count = os.write(progress, view)
        need(count > 0, "progress")
        view = view[count:]
    os.fsync(progress)
    ledger_check()


def verify_binary(raw, worker):
    if worker:
        ns["macho"](raw, 16777228, 0, WORKER_PREFIX)
    else:
        ns["signed_vendor"](raw)


def native_signature(file, architectures):
    native(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R", REQUIREMENT, str(file)])
    result = {}
    for arch in architectures:
        details = native(["/usr/bin/codesign", "--display", "--verbose=4", "--arch", arch, str(file)], merge=True)
        flags = re.search(rb"^CodeDirectory .*flags=0x([0-9a-f]+)\(runtime\)", details, re.M)
        cdhash = re.search(rb"^CDHash=([0-9a-f]{40})$", details, re.M)
        timestamp = re.search(rb"^Timestamp=(.{1,256})$", details, re.M)
        need(flags is not None and int(flags[1], 16) == 0x10000 and cdhash is not None and
             re.search(rb"^TeamIdentifier=8DVJD3J343$", details, re.M) is not None and timestamp is not None and
             timestamp[1].strip().lower() not in (b"none", b"not set", b"missing", b"invalid"), "signature")
        result[arch] = cdhash[1].decode("ascii")
    return result


def main(argv):
    global ns, custody, progress, progress_identity, progress_path, stage
    need(len(argv) in (2, 4) and argv[0] == "--input" and
         (len(argv) == 2 or argv[2:] == ["--sign", "--confirm-root-reviewed-customer-bootstrap-signing"]), "schema")
    contracts = parse(source_bytes(SCHEMA, 65536))
    input_path = Path(argv[1])
    info = os.lstat(input_path)
    need(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600, "custody")
    raw_input = source_bytes(input_path, 16384)
    value = parse(raw_input)
    validate(value, contracts)
    need(os.path.normpath(value["packetDirectory"]) == value["packetDirectory"], "schema")
    plan = {"status": "customer-bootstrap-signing-plan", "toolingSourceCommit": value["toolingSourceCommit"],
            "compileSourceCommit": COMPILE_SOURCE, "inputSha256": sha(raw_input), **READY_FALSE}
    if len(argv) == 2:
        validate(plan, contracts["$defs"]["plan"])
        print(json.dumps(plan, sort_keys=True))
        return
    stage = "platform"
    need(sys.platform == "darwin" and platform.machine() == "arm64" and os.getuid() == os.geteuid() == 501 and
         stat.S_ISFIFO(os.fstat(0).st_mode), "platform")
    budget = os.environ.get("AGLIT_CUSTOMER_BOOTSTRAP_SIGNING_BUDGET_SECONDS", "")
    need(re.fullmatch(r"[1-9][0-9]{0,2}", budget) is not None and int(budget) <= 900, "deadline")
    # Python3.9/macOS monotonic origins differ after exec. Never compare another
    # interpreter's absolute value; the outer owner caps its complete job and
    # this process computes its own relative native-operation deadline.
    limit = time.monotonic() + int(budget)
    public = source_bytes(PREREQUISITE, 1024 * 1024)
    need(sha(public) == PREREQUISITE_SHA, "source")
    marker = '\nif __name__ == "__main__":'
    text = public.decode("utf-8")
    need(text.count(marker) == 1, "source")
    ns = {"__name__": "reviewed_public_signing_prerequisite", "__file__": str(PREREQUISITE)}
    exec(compile(text[:text.index(marker)], str(PREREQUISITE), "exec"), ns)
    ns["ENV"] = {**BASE_ENV, **{key: os.environ[key] for key in QUEUE_KEYS if key in os.environ}}
    ns["DEADLINE"] = limit
    custody = ns["Custody"](501)
    for file in (Path(__file__).resolve(), SCHEMA, PREREQUISITE, input_path):
        custody.hold(file, maximum=1024 * 1024)
    need(held_bytes(PREREQUISITE, 1024 * 1024) == public and held_bytes(input_path, 16384) == raw_input, "custody")
    need(native(["/usr/sbin/sysctl", "-n", "hw.model"]).strip() == b"VirtualMac2,1", "platform")
    stage = "queue"
    need(os.environ.get("AGLIT_DEPLOY_WORK_DIR") == PIPELINE and
         os.getpriority(os.PRIO_PROCESS, 0) == 19 and os.environ.get("AGLIT_LOW_RESOURCE_SERIALIZE") == "1", "queue")
    ns["queues"](custody, 501)
    stage = "source"
    git = ["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "safe.directory=" + str(REPO)]
    need(native(git + ["rev-parse", "HEAD"]).strip().decode("ascii") == value["toolingSourceCommit"] and
         not native(git + ["status", "--porcelain", "--untracked-files=normal"]).strip(), "source")
    stage = "packet"
    packet = Path(value["packetDirectory"])
    root = packet.parent
    need(root.parent == BUILD_ROOT and packet.name == "packet", "custody")
    for directory in (BUILD_ROOT, root, packet):
        fd = custody.hold(directory, directory=True)
        need(os.fstat(fd).st_uid == 501 and stat.S_IMODE(os.fstat(fd).st_mode) == 0o700, "custody")
    need(set(os.listdir(root)) == {"packet", "signing-progress.jsonl"} and set(os.listdir(packet)) == set(PACKET_HASHES), "custody")
    packet_bytes = {}
    for name, digest in PACKET_HASHES.items():
        packet_bytes[name] = held_bytes(packet / name)
        need(sha(packet_bytes[name]) == digest, "custody")
    receipt = parse(packet_bytes["compilation-receipt.json"])
    need(receipt["sourceCommit"] == COMPILE_SOURCE and receipt["sourceHashes"] == SOURCE_HASHES and
         receipt["compilerExitCode"] == 0 and receipt["binarySha256"] == WORKER_SHA and receipt["binaryBytes"] == 434776 and
         receipt["target"] == "arm64-apple-macos14.0" and receipt["nativeUid"] == 501 and receipt["nativeModel"] == "Mac15,13" and
         all(receipt[key] is False for key in ("developerIdSigned", "executed", "installed", "runtimeReady")), "compiler")
    for name in SOURCE_HASHES:
        need(held_bytes(HERE / name) == packet_bytes[name], "source")
    verify_binary(packet_bytes["customer-guest-enrollment"], True)
    verify_binary(packet_bytes["tart-guest-agent"], False)
    unlock = held_bytes(UNLOCK, 65536)
    need(sha(unlock) == UNLOCK_SHA, "source")
    stage = "staging"
    for name in ("unsigned", "outputs"):
        os.mkdir(root / name, 0o700)
        custody.hold(root / name, directory=True)
    for name, raw in packet_bytes.items():
        copy_new(root / "unsigned", name, raw, 0o400)
    for name in ("customer-guest-enrollment", "tart-guest-agent"):
        copy_new(root / "outputs", name, packet_bytes[name], 0o755)
    progress_path = root / "signing-progress.jsonl"
    before = os.lstat(progress_path)
    need(stat.S_ISREG(before.st_mode) and before.st_uid == 501 and before.st_nlink == 1 and
         stat.S_IMODE(before.st_mode) == 0o600 and before.st_size == 0, "progress")
    progress = os.open(progress_path, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_CLOEXEC)
    stamp = lambda record: (record.st_dev, record.st_ino, record.st_uid, record.st_gid, record.st_mode, record.st_nlink)
    progress_identity = stamp(before)
    need(stamp(os.fstat(progress)) == progress_identity, "progress")
    custody.stable()
    ns["queues"](custody, 501)
    stage = "admission"
    emit({"status": "customer-bootstrap-signing-admitted", "toolingSourceCommit": value["toolingSourceCommit"],
          "compileSourceCommit": COMPILE_SOURCE, "inputSha256": sha(raw_input), "compilerReceiptSha256": COMPILE_RECEIPT_SHA,
          "workerUnsignedSha256": WORKER_SHA, "guestAgentUnsignedSha256": AGENT_SHA}, "admission", contracts)
    stage = "unlock"
    os.environ.clear()
    os.environ.update(ns["ENV"])
    private = {"__name__": "root_approved_private_unlock", "__file__": str(UNLOCK)}
    exec(compile(unlock, str(UNLOCK), "exec"), private)
    need(private["main"]() == "existing-keychains-unlocked", "unlock")
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, interrupt)
    null = os.open("/dev/null", os.O_RDONLY | os.O_CLOEXEC)
    os.dup2(null, 0)
    if null != 0:
        os.close(null)
    stage = "signing"
    files = {}
    for name, arches in (("customer-guest-enrollment", ("arm64",)), ("tart-guest-agent", ("arm64", "x86_64"))):
        file = root / "outputs" / name
        # Retire only this new output's pre-sign full stamp; all its ancestors,
        # packet inputs, compiler/source files and original unsigned copies stay held.
        custody.release_below(file)
        native(["/usr/bin/codesign", "--force", "--sign", IDENTITY, "--options", "runtime", "--timestamp", str(file)], seconds=90)
        raw = held_bytes(file)
        verify_binary(raw, name == "customer-guest-enrollment")
        cdhashes = native_signature(file, arches)
        files[name] = {"sha256": sha(raw), "size": len(raw), **cdhashes}
    stage = "result"
    custody.stable()
    ns["queues"](custody, 501)
    for name, digest in PACKET_HASHES.items():
        need(sha(held_bytes(packet / name)) == sha(held_bytes(root / "unsigned" / name)) == digest, "custody")
    result = {"status": "customer-bootstrap-signed", "toolingSourceCommit": value["toolingSourceCommit"],
              "compileSourceCommit": COMPILE_SOURCE, "inputSha256": sha(raw_input), "compilerReceiptSha256": COMPILE_RECEIPT_SHA,
              "workerUnsignedSha256": WORKER_SHA, "guestAgentUnsignedSha256": AGENT_SHA,
              "sourceHashes": SOURCE_HASHES, "vendorVersion": "0.15.0", "vendorSourceCommit": ns["VENDOR_COMMIT"],
              "vendorArchiveSha256": "eb47f402f18e742a8ea96344115ca776179f9c4c67494bc0c46a10a68db280b7",
              "workerCodePrefixSha256": WORKER_PREFIX,
              "guestAgentArm64CodePrefixSha256": ns["VENDOR_CODE"][16777228][1],
              "guestAgentX64CodePrefixSha256": ns["VENDOR_CODE"][16777223][1],
              "nativeUid": 501, "nativeModel": "VirtualMac2,1", "developerIdRequirement": REQUIREMENT,
              "hardenedRuntime": True, "secureTimestamp": True, "entitlementsAbsent": True,
              "strictNativeSignatureVerified": True, "codePrefixesVerified": True,
              "worker": files["customer-guest-enrollment"], "guestAgent": files["tart-guest-agent"], **READY_FALSE}
    validate(result, contracts["$defs"]["signed"])
    copy_new(root, "signing-receipt.json", (json.dumps(result, sort_keys=True) + "\n").encode(), 0o600)
    custody.stable()
    emit(result, "signed", contracts)


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    for item in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(item, interrupt)
    try:
        main(sys.argv[1:])
    except BaseException:
        failure = {"status": "customer-bootstrap-signing-not-completed", "stage": stage,
                   "category": category, **READY_FALSE}
        # Fixed public fields only; never output native exceptions, source,
        # paths, credentials or private helper results.
        try:
            contracts = parse(source_bytes(SCHEMA, 65536))
            validate(failure, contracts["$defs"]["failure"])
            if progress is not None:
                emit(failure, "failure", contracts)
            else:
                print(json.dumps(failure, sort_keys=True))
        except BaseException:
            pass
        sys.exit(2)
    finally:
        if progress is not None:
            os.close(progress)
        if custody is not None:
            custody.close()
