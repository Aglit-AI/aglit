#!/usr/bin/python3
"""Prepared read-only sealed1814 restore-helper observation; never transfers/runs."""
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
PUBLIC_VERIFIER = HERE / "install-customer-factory-offline.py"
VERIFIER_SHA = "21aeaea2d02f8fe574a8dffb797f77098e1379d8f0aa7526d78e912844cdd70b"
APP = Path("/Users/admin/Projects/task-worktrees/customer-final-e2e-20261013/release/customer-5.0.84-1814-signing/mac-arm64/Aglit AI.app")
RECEIPT = Path("/private/tmp/aglit-customer-sealed-app-f307bff0-3ac3-4c80-8dcf-69f84842ec76/receipt.json")
RELATIVE = "Contents/Resources/customer-restore-image"
SOURCE = "1814e6a878777e00f21d9d538049e17e3aac3678"
BUILD = "3c61bc24e5eb"
APP_CDHASH = "63eca9ec4b4e415ed0ed0f8cf200ca6e5b1d948a"
REQUIREMENT = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"'
ns = None
custody = None


def need(value):
    if not value:
        raise ValueError("guard")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def interrupt(_number, _frame):
    if ns is not None:
        ns["ABORTED"] = True


def pairs(items):
    result = {}
    for key, value in items:
        need(key not in result)
        result[key] = value
    return result


def native(args, seconds=30, merge=False):
    return ns["command"](args, seconds=seconds, merge_stderr=merge)


def read(file, maximum):
    return ns["read"](custody.hold(file, maximum=maximum), maximum)


def source():
    # The immutable public verifier definitions are loaded without dispatch.
    # Its image installer is never called and no supplied native helper executes.
    info = os.lstat(PUBLIC_VERIFIER)
    need(stat.S_ISREG(info.st_mode) and info.st_uid in (0, 501) and info.st_nlink == 1 and
         not info.st_mode & 0o022 and 0 < info.st_size <= 1024 * 1024 and os.path.realpath(PUBLIC_VERIFIER) == str(PUBLIC_VERIFIER))
    fd = os.open(PUBLIC_VERIFIER, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        fields = lambda value: (value.st_dev, value.st_ino, value.st_uid, value.st_gid, value.st_mode,
                                 value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
        raw = os.read(fd, 1024 * 1024 + 1)
        need(len(raw) == info.st_size and fields(os.fstat(fd)) == fields(info) == fields(os.lstat(PUBLIC_VERIFIER)))
        need(sha(raw) == VERIFIER_SHA)
        return raw
    finally:
        os.close(fd)


def receipt_observation(value, helper_digest):
    # Unknown receipt shapes are observed, never treated as image admission.
    # Only field names/counts and equality to known public pins can be emitted.
    need(type(value) is dict and all(type(key) is str and re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,127}", key) for key in value))
    visited, source_count, build_count, helper_count = 0, 0, 0, 0

    def walk(item, depth=0):
        nonlocal visited, source_count, build_count, helper_count
        visited += 1
        need(visited <= 20000 and depth <= 16)
        if type(item) is str:
            source_count += item == SOURCE
            build_count += item == BUILD
        elif type(item) is list:
            for child in item:
                walk(child, depth + 1)
        elif type(item) is dict:
            for key, child in item.items():
                need(type(key) is str)
                if key == RELATIVE and (child == helper_digest or
                   type(child) is dict and child.get("sha256") == helper_digest):
                    helper_count += 1
                walk(child, depth + 1)
            if item.get("path") == RELATIVE and item.get("sha256") == helper_digest:
                helper_count += 1

    walk(value)
    return {"receiptTopLevelFields": sorted(value), "receiptExpectedSourceOccurrences": source_count,
            "receiptExpectedBuildOccurrences": build_count, "receiptMatchingHelperRecords": helper_count}


def restore_macho(raw):
    # Structure only: the following native verification checks the CMS signer
    # and signed XML/DER entitlement interpretation. This helper intentionally
    # has virtualization entitlement, unlike the bootstrap no-entitlements pair.
    need(len(raw) >= 32)
    magic, cpu, subtype, kind, count, length = struct.unpack_from("<IIIIII", raw)
    need((magic, cpu, subtype, kind) == (0xfeedfacf, 16777228, 0, 2) and
         0 < count <= 128 and length <= 1024 * 1024 and 32 + length <= len(raw))
    cursor, signature = 32, None
    for _ in range(count):
        need(cursor + 8 <= 32 + length)
        command, size = struct.unpack_from("<II", raw, cursor)
        need(size >= 8 and size % 8 == 0 and cursor + size <= 32 + length)
        if command == 0x1d:
            need(signature is None and size == 16)
            signature, signature_size = struct.unpack_from("<II", raw, cursor + 8)
            need(signature >= 32 + length and signature_size >= 12 and signature + signature_size == len(raw))
            magic, blob_length, slots = struct.unpack_from(">III", raw, signature)
            need(magic == 0xfade0cc0 and blob_length <= signature_size and 0 < slots <= 64 and
                 12 + slots * 8 <= blob_length)
        cursor += size
    need(cursor == 32 + length and signature is not None)


def main():
    global ns, custody
    need(sys.argv[1:] == ["--inspect", "--confirm-original-agle-public-build-custody"] and
         sys.platform == "darwin" and platform.machine() == "arm64" and os.getuid() == os.geteuid() == 501)
    raw_source = source()
    text = raw_source.decode("utf-8")
    marker = '\nif __name__ == "__main__":'
    need(text.count(marker) == 1)
    ns = {"__name__": "readonly_sealed_restore_verifier", "__file__": str(PUBLIC_VERIFIER)}
    exec(compile(text[:text.index(marker)], str(PUBLIC_VERIFIER), "exec"), ns)
    ns["DEADLINE"] = time.monotonic() + 240
    custody = ns["Custody"](501)
    need(read(PUBLIC_VERIFIER, 1024 * 1024) == raw_source)
    need(native(["/usr/sbin/sysctl", "-n", "hw.model"]).strip() == b"VirtualMac2,1")
    need(os.getpriority(os.PRIO_PROCESS, 0) == 19)
    ns["queues"](custody, 501)
    custody.hold(APP, directory=True)
    raw_receipt = read(RECEIPT, 4 * 1024 * 1024)
    receipt_sha = sha(raw_receipt)
    receipt = json.loads(raw_receipt, object_pairs_hook=pairs, parse_constant=lambda _value: need(False))
    info = plistlib.loads(read(APP / "Contents/Info.plist", 65536))
    need(info.get("CFBundleShortVersionString") == "5.0.84" and type(info.get("CFBundleVersion")) is str and
         re.fullmatch(r"[A-Za-z0-9._-]{1,64}", info["CFBundleVersion"]))
    helper = APP / RELATIVE
    raw_helper = read(helper, 128 * 1024 ** 2)
    helper_sha = sha(raw_helper)
    restore_macho(raw_helper)
    # Unlike bootstrap worker/vendor, this sealed Apple restore helper must have
    # precisely one virtualization entitlement. Native signed entitlement data
    # is therefore checked below instead of the bootstrap no-entitlements rule.
    native(["/usr/bin/codesign", "--verify", "--strict", "--deep", "--all-architectures", "-R", REQUIREMENT, str(APP)], seconds=90)
    native(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R", REQUIREMENT, str(helper)])
    app_details = native(["/usr/bin/codesign", "--display", "--verbose=4", str(APP)], merge=True)
    need(re.search(rb"^CDHash=" + APP_CDHASH.encode() + rb"$", app_details, re.M) is not None)
    need(native(["/usr/bin/lipo", "-archs", str(helper)]).strip() == b"arm64")
    details = native(["/usr/bin/codesign", "--display", "--verbose=4", "--arch", "arm64", str(helper)], merge=True)
    cdhash = re.search(rb"^CDHash=([0-9a-f]{40})$", details, re.M)
    flags = re.search(rb"^CodeDirectory .*flags=0x([0-9a-f]+)\(runtime\)", details, re.M)
    need(cdhash is not None and flags is not None and int(flags[1], 16) == 0x10000 and
         re.search(rb"^TeamIdentifier=8DVJD3J343$", details, re.M) is not None)
    entitlements = plistlib.loads(native(["/usr/bin/codesign", "--display", "--entitlements", ":-", str(helper)]))
    need(type(entitlements) is dict and set(entitlements) == {"com.apple.security.virtualization"} and
         entitlements["com.apple.security.virtualization"] is True)
    metadata = receipt_observation(receipt, helper_sha)
    custody.stable()
    need(read(helper, 128 * 1024 ** 2) == raw_helper and read(RECEIPT, 4 * 1024 * 1024) == raw_receipt)
    custody.stable()
    print(json.dumps({"status": "sealed-restore-helper-observed", "nativeUid": 501, "nativeModel": "VirtualMac2,1",
                      "expectedArtifactSourceCommit": SOURCE, "expectedBuild": BUILD,
                      "bundleVersion": info["CFBundleVersion"], "appCdHash": APP_CDHASH,
                      "receiptSha256": receipt_sha, "helperSha256": helper_sha, "helperBytes": len(raw_helper),
                      "helperCdHash": cdhash[1].decode(), "strictNativeSignatureVerified": True,
                      "virtualizationOnlyEntitlements": True, "heldPrePostBytesUnchanged": True,
                      **metadata, "sealedBuildAdmission": False, "transferred": False, "helperExecuted": False,
                      "imageOperations": False, "runtimeReady": False, "distributionEligible": False}, sort_keys=True))


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    for item in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(item, interrupt)
    try:
        main()
    except BaseException:
        print('{"status":"sealed-restore-helper-observation-rejected","transferred":false,"helperExecuted":false,"imageOperations":false,"runtimeReady":false,"distributionEligible":false}')
        sys.exit(2)
    finally:
        if custody is not None:
            custody.close()
