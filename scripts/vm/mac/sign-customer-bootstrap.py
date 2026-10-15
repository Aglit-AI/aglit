#!/usr/bin/python3
"""Plan-default, source-pinned public bootstrap signing. Root owns execution."""
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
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
PREREQUISITE_SHA = "34a89f331d1a4869107051f3919812f6700397636a76ed97807c64c04d4a11c5"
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
RESTORE_SOURCE = "1814e6a878777e00f21d9d538049e17e3aac3678"
RESTORE_SOURCE_HASHES = {
    "packages/desktop-app/electron/customer-restore-image.swift": "4a0960068905c3d17955629c16ccd2852151c67a299e17edc0396f4342f53e21",
    "packages/desktop-app/resources/entitlements.customer-restore.plist": "71b58d0af6a31957de993934e94ad7c9e238a435994b3ac98a607b89c7a316c6",
}
RESTORE_RECEIPT_SHA = "e232c03bb88758796508d75b38ef6b2967c3a20b933bd6f8aa8c168c675755c8"
RESTORE_SHA = "e211f4dd54038b70c20e9ecb2af0fc1959602792955a25847145dc8a17c62086"
RESTORE_PREFIX = "4a54ffc05eb8f09e50a3bb0cf5cf53c556529b68e5bc3d43d0726243537cce8a"
PACKET_HASHES.update({Path(name).name: digest for name, digest in RESTORE_SOURCE_HASHES.items()})
PACKET_HASHES.update({"restore-compilation-receipt.json": RESTORE_RECEIPT_SHA, "customer-restore-image": RESTORE_SHA})
# Each helper keeps its actual native compilation source and receipt. In
# particular, the observer's successful output is not relabelled as the later
# viewer correction, and its original receipt retains that failed viewer build.
DESKTOP_SOURCE_HASHES = {
    "packages/desktop-app/electron/customer-tart-channel.swift": "eae30231a79fd547cbee3230b475760b7e583d9109e8bd3a50cc8c055199214e",
    "packages/desktop-app/electron/customer-mac-vnc-client.swift": "f1abd11d316941e2977ab9385074858e4894a464a2606c30ac9add7ca6bb7fca",
    "packages/desktop-app/electron/customer-mac-guest-desktop-observer.swift": "335da19425b5a2f367ebe17f37b134f60e79ae0a05e130a7cda89f432fe044cc",
    "packages/desktop-app/electron/customer-mac-desktop-continuation.schema.json": "46e99d209e2b07084fe5f20d0ff872cd05421d1dd839781be929f43bace617b5",
}
DESKTOP_BINDINGS = {
    "customer-tart-channel": {
        "compileSourceCommit": "48bbb7fee5c468f622b57b2ca12d7adce3cf46b1",
        "compilerReceiptSha256": "7b47717419a38befe75d4e573cc3873a5af1880bc41b4e8be430c41c472029ae",
        "sourceSha256": DESKTOP_SOURCE_HASHES["packages/desktop-app/electron/customer-tart-channel.swift"],
        "unsignedSha256": "192c09f025f5c1af8c550c691534307a31cb4e2b36278cb692eb841c9960a4a8",
        "unsignedBytes": 86680,
        "codePrefixSha256": "892f8dbfa2d55725e8ee160cd71aa22120293f3824aa4f025a472e1b48951464",
        "entitlementsAbsent": True,
    },
    "customer-mac-vnc-client": {
        "compileSourceCommit": "2aea90d7601bec85a7acb1691fed2430f43b825c",
        "compilerReceiptSha256": "8c6f2d28a9181c807f8a74c906fa4d590a1932d843bcf60564d2813090d300b3",
        "sourceSha256": DESKTOP_SOURCE_HASHES["packages/desktop-app/electron/customer-mac-vnc-client.swift"],
        "unsignedSha256": "ea43dd3e9220d39e1c711bf55ea32362167a7db1c0a48457a3e36578288801cd",
        "unsignedBytes": 200296,
        "codePrefixSha256": "40284e9059ed1bac8ea5ab841c176c94f799176e0f49f190f564e2171d804228",
        "entitlementsAbsent": True,
    },
    "customer-guest-desktop-observer": {
        "compileSourceCommit": "d4e93242c1cfa56ac5a57911dbbfd214321724e4",
        "compilerReceiptSha256": "6271a8fbf2f4725add0865e1bf6134c74e341012d96fc01c6df963db6ca22097",
        "sourceSha256": DESKTOP_SOURCE_HASHES["packages/desktop-app/electron/customer-mac-guest-desktop-observer.swift"],
        "unsignedSha256": "bb62bac9251dc14f29ad5ef91f495d4a1a37f868cb9a31836539baeac4ec2722",
        "unsignedBytes": 196864,
        "codePrefixSha256": "21756bdc3b8891a0bf18b731c9a4f2d3db377d74fa276d9f4b4a4a148e70242d",
        "entitlementsAbsent": True,
    },
}
DESKTOP_RECEIPT_NAMES = {
    "customer-tart-channel": "tart-channel-compilation-receipt.json",
    "customer-mac-vnc-client": "desktop-compilation-receipt.json",
    "customer-guest-desktop-observer": "observer-compilation-receipt.json",
}
PACKET_HASHES.update({Path(name).name: digest for name, digest in DESKTOP_SOURCE_HASHES.items()})
for helper, binding in DESKTOP_BINDINGS.items():
    PACKET_HASHES[helper] = binding["unsignedSha256"]
    PACKET_HASHES[DESKTOP_RECEIPT_NAMES[helper]] = binding["compilerReceiptSha256"]
BINARY_ARCHITECTURES = {"customer-guest-enrollment": ("arm64",), "tart-guest-agent": ("arm64", "x86_64"),
                        "customer-restore-image": ("arm64",), **{name: ("arm64",) for name in DESKTOP_BINDINGS}}
BUILD_ROOT = Path("/Users/admin/.aglit-ai/purgeable-artifacts")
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


def restore_binary(raw, signed):
    if not signed:
        ns["macho"](raw, 16777228, 0, RESTORE_PREFIX)
        return
    # Preserve the independently compiled code prefix while admitting only the
    # restore helper's signed virtualization entitlement. Bootstrap artifacts
    # continue to use the authoritative no-entitlements verifier unchanged.
    need(len(raw) >= 32, "signature")
    magic, cpu, subtype, filetype, count, length = struct.unpack_from("<IIIIII", raw)
    need((magic, cpu, subtype, filetype) == (0xfeedfacf, 16777228, 0, 2) and
         0 < count <= 128 and length <= 1024 * 1024 and 32 + length <= len(raw), "signature")
    normalized, cursor, signature, linkedit = bytearray(raw), 32, None, False
    for _ in range(count):
        need(cursor + 8 <= 32 + length, "signature")
        command, command_size = struct.unpack_from("<II", raw, cursor)
        need(command_size >= 8 and command_size % 8 == 0 and cursor + command_size <= 32 + length, "signature")
        if command == 0x1d:
            need(signature is None and command_size == 16, "signature")
            signature, signature_size = struct.unpack_from("<II", raw, cursor + 8)
            need(signature >= 32 + length and signature + signature_size == len(raw) and signature_size >= 12, "signature")
            blob = raw[signature:]
            blob_magic, blob_size, count_slots = struct.unpack_from(">III", blob)
            need(blob_magic == 0xfade0cc0 and 0 < count_slots <= 64 and
                 12 + count_slots * 8 <= blob_size <= signature_size, "signature")
            slots, ranges, xml = set(), [], None
            for index in range(count_slots):
                slot, offset = struct.unpack_from(">II", blob, 12 + index * 8)
                need(slot in (0, 2, 5, 7, 0x10000) and slot not in slots and
                     12 + count_slots * 8 <= offset and offset + 8 <= blob_size, "signature")
                item_magic, item_size = struct.unpack_from(">II", blob, offset)
                need(item_size >= 8 and offset + item_size <= blob_size and
                     not any(offset < end and begin < offset + item_size for begin, end in ranges), "signature")
                slots.add(slot)
                ranges.append((offset, offset + item_size))
                if slot == 5:
                    need(item_magic == 0xfade7171, "signature")
                    xml = plistlib.loads(blob[offset + 8:offset + item_size])
                elif slot == 7:
                    need(item_magic == 0xfade7172, "signature")
                else:
                    need(item_magic not in (0xfade7171, 0xfade7172), "signature")
            need({0, 5, 7, 0x10000} <= slots and xml == {"com.apple.security.virtualization": True} and
                 type(xml["com.apple.security.virtualization"]) is bool, "signature")
            struct.pack_into("<I", normalized, cursor + 12, 0)
        if command == 0x19 and raw[cursor + 8:cursor + 24] == b"__LINKEDIT" + bytes(6):
            need(not linkedit and command_size == 72, "signature")
            linkedit = True
            struct.pack_into("<Q", normalized, cursor + 32, 0)
            struct.pack_into("<Q", normalized, cursor + 48, 0)
        cursor += command_size
    need(cursor == 32 + length and signature is not None and linkedit and
         sha(normalized[:signature]) == RESTORE_PREFIX, "signature")


def verify_binary(raw, name, signed=False):
    if name == "customer-guest-enrollment":
        ns["macho"](raw, 16777228, 0, WORKER_PREFIX)
    elif name == "customer-restore-image":
        restore_binary(raw, signed)
    elif name in DESKTOP_BINDINGS:
        ns["macho"](raw, 16777228, 0, DESKTOP_BINDINGS[name]["codePrefixSha256"])
    else:
        need(name == "tart-guest-agent", "signature")
        ns["signed_vendor"](raw)


def native_signature(file, architectures):
    native(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R", REQUIREMENT, str(file)])
    result = {}
    for arch in architectures:
        details = native(["/usr/bin/codesign", "--display", "--verbose=4", "--arch", arch, str(file)], merge=True)
        flags = re.findall(rb"^CodeDirectory v=[0-9]+ size=[0-9]+ flags=0x([0-9a-f]+)(?:\([^\r\n)]*\))?(?:[ \t][^\r\n]*)?$", details, re.M)
        cdhash = re.search(rb"^CDHash=([0-9a-f]{40})$", details, re.M)
        timestamp = re.search(rb"^Timestamp=(.{1,256})$", details, re.M)
        need(len(flags) == 1 and int(flags[0], 16) == 0x10000 and cdhash is not None and
             re.search(rb"^TeamIdentifier=8DVJD3J343$", details, re.M) is not None and timestamp is not None and
             timestamp[1].strip().lower() not in (b"none", b"not set", b"missing", b"invalid"), "signature")
        result[arch] = cdhash[1].decode("ascii")
    return result


def desktop_receipts(packet_bytes):
    for name in DESKTOP_SOURCE_HASHES:
        need(held_bytes(REPO / name) == packet_bytes[Path(name).name], "source")
    relay = parse(packet_bytes[DESKTOP_RECEIPT_NAMES["customer-tart-channel"]])
    binding = DESKTOP_BINDINGS["customer-tart-channel"]
    need(relay["status"] == "customer-tart-channel-compiled" and
         relay["source"] == binding["compileSourceCommit"] and relay["sourceSha256"] == binding["sourceSha256"] and
         relay["queueExitCode"] == 0 and relay["target"] == "arm64-apple-macos14" and
         relay["nativeUid"] == 501 and relay["nativeModel"] == "Mac15,13" and
         relay["binaryBytes"] == binding["unsignedBytes"] and relay["binarySha256"] == binding["unsignedSha256"] and
         all(relay[key] is False for key in ("compiledHelperExecuted", "nativeTransportVerified", "privateInputSent",
             "vmStarted", "distributionReady")), "compiler")
    final = parse(packet_bytes[DESKTOP_RECEIPT_NAMES["customer-mac-vnc-client"]])
    observer = parse(packet_bytes[DESKTOP_RECEIPT_NAMES["customer-guest-desktop-observer"]])
    desktop_inputs = {Path(name).name: digest for name, digest in DESKTOP_SOURCE_HASHES.items()
                      if not name.endswith("customer-tart-channel.swift")}
    need(final["kind"] == observer["kind"] == "customer-mac-desktop-native-compilation-v1" and
         final["status"] == "native-compiled" and observer["status"] == "native-compilation-failed" and
         final["inputs"] == desktop_inputs and
         observer["inputs"]["customer-mac-guest-desktop-observer.swift"] == desktop_inputs["customer-mac-guest-desktop-observer.swift"] and
         observer["inputs"]["customer-mac-desktop-continuation.schema.json"] == desktop_inputs["customer-mac-desktop-continuation.schema.json"] and
         observer["inputs"]["customer-mac-vnc-client.swift"] == "5d93e51b6011b2470677bff7375ef03529388c2a6ca788305e95baf25617ac66" and
         observer["outputs"]["customer-mac-vnc-client"]["compilerExit"] == 1, "compiler")
    for receipt, helper in ((final, "customer-mac-vnc-client"), (observer, "customer-guest-desktop-observer")):
        binding = DESKTOP_BINDINGS[helper]
        output = receipt["outputs"][helper]
        need(receipt["sourceCommit"] == binding["compileSourceCommit"] and
             receipt["target"] == "arm64-apple-macos14.0" and receipt["uid"] == 501 and
             receipt["hostModel"] == "Mac15,13" and receipt["priority"] == 19 and
             output["compilerExit"] == 0 and output["sha256"] == binding["unsignedSha256"] and
             output["bytes"] == binding["unsignedBytes"] and
             all(output[key] is False for key in ("developerIdVerified", "executed")) and
             all(receipt[key] is False for key in ("developerIdVerified", "executed", "installed", "firstGuiLoginVerified",
                 "vmStarted", "volumeOwnershipVerified", "runtimeReady", "signedForDistribution")), "compiler")
    reused = final["reusedObserver"]
    binding = DESKTOP_BINDINGS["customer-guest-desktop-observer"]
    need(reused["compilationReceiptSha256"] == binding["compilerReceiptSha256"] and
         reused["sourceCommit"] == binding["compileSourceCommit"] and reused["sourceSha256"] == binding["sourceSha256"] and
         reused["sha256"] == binding["unsignedSha256"] and reused["bytes"] == binding["unsignedBytes"] and
         reused["compilerExit"] == 0 and reused["developerIdVerified"] is False and reused["executed"] is False, "compiler")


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
            "compileSourceCommit": COMPILE_SOURCE, "restoreCompileSourceCommit": RESTORE_SOURCE,
            "inputSha256": sha(raw_input), "desktopCompileBindings": DESKTOP_BINDINGS, **READY_FALSE}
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
    need(os.environ.get("AGLIT_DEPLOY_WORK_DIR") in (None, "/Users/admin/.aglit-ai/deploy/aglit-ai") and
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
        info = os.fstat(fd)
        need(info.st_uid == 501 and not info.st_mode & 0o022 and
             (directory == BUILD_ROOT or stat.S_IMODE(info.st_mode) == 0o700), "custody")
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
    restore_receipt = parse(packet_bytes["restore-compilation-receipt.json"])
    need(restore_receipt["sourceCommit"] == RESTORE_SOURCE and restore_receipt["sourceHashes"] == RESTORE_SOURCE_HASHES and
         restore_receipt["compilerExitCode"] == 0 and restore_receipt["originalQueueActionExitCode"] == 137 and
         restore_receipt["postCompileGuardCorrection"] == "load-command-size-shadowing" and
         restore_receipt["binarySha256"] == RESTORE_SHA and restore_receipt["binaryBytes"] == 65816 and
         restore_receipt["codePrefixSha256"] == RESTORE_PREFIX and restore_receipt["target"] == "arm64-apple-macos14.0" and
         restore_receipt["nativeUid"] == 501 and restore_receipt["nativeModel"] == "Mac15,13" and
         restore_receipt["nativeQueueVerified"] is True and restore_receipt["nativeAdHocSignatureVerified"] is True and
         all(restore_receipt[key] is False for key in ("developerIdSigned", "virtualizationEntitlementSigned", "executed",
             "installed", "catalogQueried", "runtimeReady", "distributionEligible")), "compiler")
    entitlement = plistlib.loads(packet_bytes["entitlements.customer-restore.plist"])
    need(entitlement == {"com.apple.security.virtualization": True} and
         type(entitlement["com.apple.security.virtualization"]) is bool, "source")
    desktop_receipts(packet_bytes)
    for name in BINARY_ARCHITECTURES:
        verify_binary(packet_bytes[name], name)
    unlock = held_bytes(UNLOCK, 65536)
    need(sha(unlock) == UNLOCK_SHA, "source")
    stage = "staging"
    for name in ("unsigned", "outputs"):
        os.mkdir(root / name, 0o700)
        custody.hold(root / name, directory=True)
    for name, raw in packet_bytes.items():
        copy_new(root / "unsigned", name, raw, 0o400)
    for name in BINARY_ARCHITECTURES:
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
          "workerUnsignedSha256": WORKER_SHA, "guestAgentUnsignedSha256": AGENT_SHA,
          "restoreCompileSourceCommit": RESTORE_SOURCE, "restoreCompilerReceiptSha256": RESTORE_RECEIPT_SHA,
          "restoreUnsignedSha256": RESTORE_SHA, "desktopCompileBindings": DESKTOP_BINDINGS}, "admission", contracts)
    stage = "unlock"
    os.environ.clear()
    os.environ.update(ns["ENV"])
    private = {"__name__": "root_approved_private_unlock", "__file__": str(UNLOCK)}
    exec(compile(unlock, str(UNLOCK), "exec"), private)
    signer_argv = sys.argv
    sys.argv = [str(UNLOCK)]
    try:
        need(private["main"]() == "existing-keychains-unlocked", "unlock")
    finally:
        sys.argv = signer_argv
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, interrupt)
    null = os.open("/dev/null", os.O_RDONLY | os.O_CLOEXEC)
    os.dup2(null, 0)
    if null != 0:
        os.close(null)
    stage = "signing"
    files = {}
    for name, arches in BINARY_ARCHITECTURES.items():
        file = root / "outputs" / name
        # Retire only this new output's pre-sign full stamp; all its ancestors,
        # packet inputs, compiler/source files and original unsigned copies stay held.
        custody.release_below(file)
        sign = ["/usr/bin/codesign", "--force", "--sign", IDENTITY, "--options", "runtime", "--timestamp"]
        if name == "customer-restore-image":
            sign += ["--entitlements", str(root / "unsigned" / "entitlements.customer-restore.plist")]
        native(sign + [str(file)], seconds=90)
        raw = held_bytes(file)
        verify_binary(raw, name, signed=True)
        cdhashes = native_signature(file, arches)
        if name == "customer-restore-image":
            actual = plistlib.loads(native(["/usr/bin/codesign", "--display", "--entitlements", ":-", "--arch", "arm64", str(file)]))
            need(actual == {"com.apple.security.virtualization": True} and
                 type(actual["com.apple.security.virtualization"]) is bool, "signature")
        files[name] = {"sha256": sha(raw), "size": len(raw), **cdhashes}
    stage = "result"
    custody.stable()
    ns["queues"](custody, 501)
    for name, digest in PACKET_HASHES.items():
        need(sha(held_bytes(packet / name)) == sha(held_bytes(root / "unsigned" / name)) == digest, "custody")
    result = {"status": "customer-bootstrap-signed", "toolingSourceCommit": value["toolingSourceCommit"],
              "compileSourceCommit": COMPILE_SOURCE, "inputSha256": sha(raw_input), "compilerReceiptSha256": COMPILE_RECEIPT_SHA,
              "workerUnsignedSha256": WORKER_SHA, "guestAgentUnsignedSha256": AGENT_SHA,
              "restoreCompileSourceCommit": RESTORE_SOURCE, "restoreCompilerReceiptSha256": RESTORE_RECEIPT_SHA,
              "restoreUnsignedSha256": RESTORE_SHA, "restoreSourceHashes": RESTORE_SOURCE_HASHES,
              "restoreCodePrefixSha256": RESTORE_PREFIX, "restoreVirtualizationEntitlementOnly": True,
              "sourceHashes": SOURCE_HASHES, "vendorVersion": "0.15.0", "vendorSourceCommit": ns["VENDOR_COMMIT"],
              "vendorArchiveSha256": "eb47f402f18e742a8ea96344115ca776179f9c4c67494bc0c46a10a68db280b7",
              "workerCodePrefixSha256": WORKER_PREFIX,
              "guestAgentArm64CodePrefixSha256": ns["VENDOR_CODE"][16777228][1],
              "guestAgentX64CodePrefixSha256": ns["VENDOR_CODE"][16777223][1],
              "nativeUid": 501, "nativeModel": "VirtualMac2,1", "developerIdRequirement": REQUIREMENT,
              "hardenedRuntime": True, "secureTimestamp": True, "bootstrapEntitlementsAbsent": True,
              "strictNativeSignatureVerified": True, "codePrefixesVerified": True,
              "worker": files["customer-guest-enrollment"], "guestAgent": files["tart-guest-agent"],
              "restoreHelper": files["customer-restore-image"], "desktopCompileBindings": DESKTOP_BINDINGS,
              "desktopSourceHashes": DESKTOP_SOURCE_HASHES, "desktopEntitlementsAbsent": True,
              "desktopHelpers": {name: files[name] for name in DESKTOP_BINDINGS}, **READY_FALSE}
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
