#!/usr/bin/env python3
"""Plan-default compiler/signing packet for the fresh vendor-image bootstrap.

Only the original admitted native build queue may produce. This never runs the
helper, a VM, an installer, a credential command or a publication operation.
"""
import importlib.util
import json
import os
from pathlib import Path
import platform
import pwd
import re
import signal
import stat
import sys

from customer_shared_admin_native import (
    IDENTITY, REPO, guards, new_file, parse, public_bytes,
    require, sha, source_closure, standalone_worker_signature, validate,
)

HERE = Path(__file__).resolve().parent
SCHEMA = HERE / "customer-vendor-bootstrap.schema.json"
SOURCES = ("scripts/vm/mac/customer-vendor-bootstrap-native.swift",
           "scripts/vm/mac/customer-vendor-bootstrap.swift",
           "scripts/vm/mac/customer-vendor-bootstrap.schema.json")
EXTRA = (*SOURCES, "scripts/vm/mac/produce-customer-vendor-bootstrap.py",
         "scripts/vm/mac/produce-customer-shared-admin-native.py")
IDENTIFIER = "ai.aglit.customer.vendor-bootstrap-v1"
HELPER = "customer-vendor-bootstrap"
BUNDLE = "AglitVendorBootstrap.bundle"
MANIFEST = HELPER + ".json"
TARGET = "arm64-apple-macos14.0"
PHASE = "input"


def run(argv):
    global PHASE
    require(len(argv) in (2, 4) and argv[0] == "--input" and
            (len(argv) == 2 or argv[2:] == ["--produce", "--confirm-reviewed-vendor-bootstrap-producer"]), "schema")
    input_path = Path(argv[1])
    info = os.lstat(input_path)
    require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600, "custody")
    raw = public_bytes(input_path, 16384)
    value, contract = parse(raw), parse(public_bytes(SCHEMA, 65536))
    input_rule = "producerInputWithKeychain" if value.get("kind") == "aglit-customer-vendor-bootstrap-producer-input-v2" else "producerInput"
    validate(value, contract["$defs"][input_rule])
    if len(argv) == 2:
        return {"kind": "aglit-customer-vendor-bootstrap-plan-v1", "state": "plan-only",
                "sourceCommit": value["sourceCommit"], "inputSha256": sha(raw),
                "helpersExecuted": False, "installed": False}
    PHASE = "native-queue"
    require(platform.system() == "Darwin" and platform.machine() == "arm64" and
            os.getuid() == os.geteuid() == 501 and os.getpriority(os.PRIO_PROCESS, 0) == 19 and
            os.environ.get("AGLIT_LOW_RESOURCE_SERIALIZE") == "1", "platform")
    ctx = guards(900)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, ctx["abort"])
    account = pwd.getpwuid(501)
    home = account.pw_dir
    ctx["ENV"].update(HOME=home, USER=account.pw_name, LOGNAME=account.pw_name)
    signing = []
    if "signingKeychain" in value:
        keychain = Path(value["signingKeychain"])
        require(keychain == Path(home) / "Library/Keychains/aglit-desktop-developer-id.keychain-db", "custody")
        key_info = os.lstat(keychain)
        require(stat.S_ISREG(key_info.st_mode) and key_info.st_uid == 501 and
                not key_info.st_mode & 0o077 and not keychain.is_symlink(), "custody")
        signing = ["--keychain", str(keychain)]
    custody = ctx["Custody"](501)
    compiler_custody = None
    try:
        model = ctx["command"](["/usr/sbin/sysctl", "-n", "hw.model"]).strip()
        require(model == b"VirtualMac2,1" or re.fullmatch(rb"(?:Mac|MacBookPro|MacBookAir|Macmini|MacPro|MacStudio|iMac)[0-9]+,[0-9]+", model), "platform")
        job = Path(value["jobDirectory"])
        require(job.parent in (Path(home) / ".aglit-ai/pipelines/artifacts",
                               Path(home) / ".aglit-ai/purgeable-artifacts"), "custody")
        ctx["queues"](custody, 501)
        require(ctx["read"](custody.hold(input_path, maximum=16384), 16384) == raw, "custody")
        PHASE = "source"
        source_closure(ctx, custody, value["sourceCommit"], EXTRA)
        # Import only the already held/frozen toolchain custody implementation;
        # its CLI is guarded by __main__ and is never invoked here.
        module_path = HERE / "produce-customer-shared-admin-native.py"
        spec = importlib.util.spec_from_file_location("vendor_frozen_apple_toolchain", module_path)
        require(spec and spec.loader, "source")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        compiler_custody = module.AppleToolchainCustody()
        source_closure(ctx, custody, value["sourceCommit"], EXTRA)
        source_data = {name: ctx["read"](custody.hold(REPO / name, maximum=1048576), 1048576) for name in SOURCES}
        source_hashes = {name: sha(data) for name, data in source_data.items()}
        job = Path(value["jobDirectory"])
        parent = custody.hold(job.parent, directory=True)
        require(os.fstat(parent).st_uid == 501 and stat.S_IMODE(os.fstat(parent).st_mode) == 0o700 and
                not os.path.lexists(job), "custody")
        PHASE = "reserve-namespace"
        os.mkdir(job, 0o700)
        new_file(job / "pending.json", (json.dumps({"kind": "aglit-customer-vendor-bootstrap-pending-v1",
            "inputSha256": sha(raw), "sourceCommit": value["sourceCommit"], "helpersExecuted": False}, sort_keys=True) + "\n").encode(), 0o600)
        for child in ("source", "module-cache", "unsigned", "relocation"):
            os.mkdir(job / child, 0o700)
            custody.hold(job / child, directory=True)
        for name, data in source_data.items():
            new_file(job / "source" / Path(name).name, data, 0o600)
            custody.hold(job / "source" / Path(name).name)
        PHASE = "apple-toolchain-compiler"
        compiler = ctx["command"](["/usr/bin/xcrun", "--find", "swiftc"]).strip().decode("ascii")
        compiler_real = str(Path(compiler).resolve(strict=True))
        compiler_stamp = ctx["full_stamp"](os.lstat(compiler))
        PHASE = "apple-toolchain-sdk"
        sdk = str(Path(ctx["command"](["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]).strip().decode("ascii")).resolve(strict=True))
        comp_rule = contract["$defs"]["compilation"]["properties"]
        for field, item in (("compilerPath", compiler), ("compilerRealPath", compiler_real), ("sdkPath", sdk)):
            validate(item, comp_rule[field])
        compiler_fd = compiler_custody.hold(Path(compiler_real))
        compiler_custody.hold(Path(sdk), directory=True)
        # This re-reads a large Apple binary under background I/O. Observed
        # native custody checks vary substantially; keep the overall 900s bound.
        PHASE = "apple-toolchain-signature"
        ctx["command"](["/usr/bin/codesign", "--verify", "--strict", "-R", "=anchor apple", compiler_real], seconds=240)
        PHASE = "apple-toolchain-version"
        version = ctx["command"]([compiler, "--version"])

        def stable():
            require(ctx["full_stamp"](os.lstat(compiler)) == compiler_stamp and str(Path(compiler).resolve(strict=True)) == compiler_real, "custody")
            custody.stable()
            compiler_custody.stable()

        PHASE = "native-compilation"
        unsigned = job / "unsigned" / HELPER
        # Prefix maps prevent task/developer paths from entering shipped code.
        args = [compiler, "-parse-as-library", "-O", "-target", TARGET, "-sdk", sdk,
                "-module-cache-path", str(job / "module-cache"),
                "-file-prefix-map", str(job) + "=/aglit-native",
                "-debug-prefix-map", str(job) + "=/aglit-native", "-o", str(unsigned),
                *[str(job / "source" / Path(name).name) for name in SOURCES if name.endswith(".swift")]]
        stable()
        ctx["command"](args, seconds=240)
        stable()
        unsigned_data = ctx["read"](custody.hold(unsigned, maximum=1048576), 1048576)
        prefix = ctx["macho"](unsigned_data, 16777228, 0)
        compilation = {"kind": "aglit-customer-vendor-bootstrap-compilation-v1",
            "sourceCommit": value["sourceCommit"], "sourceHashes": source_hashes, "target": TARGET,
            "compilerPath": compiler, "compilerRealPath": compiler_real,
            "compilerBinarySha256": ctx["digest"](compiler_fd), "compilerVersionSha256": sha(version), "sdkPath": sdk,
            "compilerArgumentsSha256": sha(json.dumps(args, separators=(",", ":")).encode()),
            "unsignedBinarySha256": sha(unsigned_data), "unsignedBinaryBytes": len(unsigned_data),
            "codePrefixSha256": prefix, "helpersExecuted": False, "installed": False}
        validate(compilation, contract["$defs"]["compilation"])
        compilation_raw = (json.dumps(compilation, sort_keys=True, separators=(",", ":")) + "\n").encode()
        PHASE = "standalone-signing"
        signed_file = job / "relocation" / HELPER
        new_file(signed_file, unsigned_data, 0o755)
        stable()
        ctx["command"](["/usr/bin/codesign", "--force", "--sign", IDENTITY, *signing, "--identifier", IDENTIFIER,
                        "--options", "runtime", "--timestamp", str(signed_file)], seconds=120)
        standalone_worker_signature(ctx, signed_file)
        ctx["command"](["/usr/bin/codesign", "--verify", "--strict", "-R", '=identifier "' + IDENTIFIER + '"', str(signed_file)])
        signed = ctx["read"](custody.hold(signed_file, maximum=1048576), 1048576)
        ctx["macho"](signed, 16777228, 0, prefix)
        manifest = {"kind": "aglit-customer-vendor-bootstrap-native-v1", "sourceCommit": value["sourceCommit"],
            "sourceHashes": source_hashes, "target": TARGET, "bytes": len(signed), "sha256": sha(signed),
            "codePrefixSha256": prefix, "identifier": IDENTIFIER, "publisherTeamId": "8DVJD3J343",
            "hardenedRuntime": True, "entitlementsAbsent": True, "compilerReceiptSha256": sha(compilation_raw)}
        validate(manifest, contract["$defs"]["nativeManifest"])
        manifest_raw = (json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n").encode()
        PHASE = "publisher-packet"
        bundle = job / BUNDLE
        for folder in (bundle, bundle / "Contents", bundle / "Contents/Resources"):
            os.mkdir(folder, 0o700)
        resources = bundle / "Contents/Resources"
        new_file(resources / HELPER, signed, 0o755)
        new_file(resources / MANIFEST, manifest_raw, 0o600)
        new_file(resources / "compilation-receipt.json", compilation_raw, 0o600)
        import plistlib
        new_file(bundle / "Contents/Info.plist", plistlib.dumps({"CFBundleIdentifier": IDENTIFIER,
            "CFBundlePackageType": "BNDL", "CFBundleVersion": "1", "CFBundleShortVersionString": "1.0.0",
            "AglitSourceCommit": value["sourceCommit"]}), 0o644)
        stable()
        ctx["command"](["/usr/bin/codesign", "--force", "--sign", IDENTITY, *signing, "--identifier", IDENTIFIER,
                        "--timestamp", str(bundle)], seconds=120)
        PHASE = "sealed-admission"
        ctx["command"](["/usr/bin/codesign", "--verify", "--deep", "--strict", "--all-architectures", "-R",
                        ctx["AGLIT"] + ' and identifier "' + IDENTIFIER + '"', str(bundle)])
        standalone_worker_signature(ctx, resources / HELPER)
        require(public_bytes(resources / HELPER) == signed and public_bytes(resources / MANIFEST) == manifest_raw and
                public_bytes(resources / "compilation-receipt.json") == compilation_raw, "custody")
        source_closure(ctx, custody, value["sourceCommit"], EXTRA)
        stable()
        result = {"kind": "aglit-customer-vendor-bootstrap-producer-receipt-v1", "state": "publisher-sealed",
                  "sourceCommit": value["sourceCommit"], "inputSha256": sha(raw), "manifestSha256": sha(manifest_raw),
                  "signedBinarySha256": sha(signed), "signedBinaryBytes": len(signed),
                  "helpersExecuted": False, "installed": False}
        new_file(job / "receipt.json", (json.dumps(result, sort_keys=True) + "\n").encode(), 0o600)
        return result
    finally:
        if compiler_custody:
            compiler_custody.close()
        custody.close()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(run(sys.argv[1:]), sort_keys=True))
    except Exception as error:
        safe_categories = {"schema", "custody", "source", "platform", "queue", "compiler", "native-exit",
                           "output-limit", "deadline", "supervision", "signature", "artifact", "write"}
        category = error.args[0] if error.args and type(error.args[0]) is str and error.args[0] in safe_categories else "guard"
        print(json.dumps({"kind": "aglit-customer-vendor-bootstrap-producer-failed-v1", "phase": PHASE,
                          "category": category, "helpersExecuted": False, "installed": False}), file=sys.stderr)
        sys.exit(1)
