#!/usr/bin/env python3
"""Plan-default NEW shared-admin source-observing compiler and publisher sealer.

Never starts a VM, executes a produced helper, changes credentials, unlocks a
keychain, or qualifies an installer. Execution requires the existing native
heavy/finite queue and native signing consent; flags and claimed IDs grant none.
"""
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import signal
import stat
import sys

from customer_shared_admin_native import (
    AGENT_SHA256, BUNDLE_NAME, HELPER_SOURCES, IDENTITY, IDENTIFIER, MANIFEST,
    POLICY, REPO, SCHEMA, SOURCES, STANDALONE_RECEIPT, STANDALONE_WORKER,
    admit_bundle, guards, new_file, parse, public_bytes, require, sha,
    sign_standalone_worker, source_closure, validate,
)

STAGE = "schema"
TARGET = "arm64-apple-macos14.0"
READY_FALSE = {"helpersExecuted": False, "installed": False,
               "factoryQualified": False, "distributionEligible": False}


class AppleToolchainCustody:
    """Root-owned immutable compiler/SDK, under the standard admin Apps parent.

    Private release inputs continue to use the unchanged legacy Custody policy.
    This exception applies only to /Applications itself, not its Xcode contents.
    Full directory timestamps inside Xcode detect replacement or rename while a
    compiler is in use, including through the admin-writable platform parent.
    """
    def __init__(self):
        self.held, self.bundle = {}, None

    def stamp(self, path, info):
        value = (info.st_dev, info.st_ino, info.st_uid, info.st_gid, info.st_mode)
        if path not in (Path('/'), Path('/Applications')):
            value += (info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        return value

    def hold(self, path, directory=False, maximum=512 * 1024 * 1024):
        path = Path(path)
        xcode = (len(path.parts) > 4 and path.parts[1] == 'Applications' and
                 re.fullmatch(r'Xcode[^/\r\n\x00]*\.app', path.parts[2]) and
                 path.parts[3:5] == ('Contents', 'Developer'))
        command_line_tools = Path('/Library/Developer/CommandLineTools')
        clt = path == command_line_tools or command_line_tools in path.parents
        require(path.is_absolute() and os.path.normpath(str(path)) == str(path) and
                (xcode or clt), 'compiler-custody')
        bundle = Path(*path.parts[:3]) if xcode else command_line_tools
        require(self.bundle in (None, bundle), 'compiler-custody')
        self.bundle = bundle
        for current in [Path('/'), *reversed(path.parents), path]:
            if current in self.held:
                continue
            info = os.lstat(current)
            is_dir = current != path or directory
            platform_parent = current == Path('/Applications')
            require(not stat.S_ISLNK(info.st_mode) and os.path.realpath(current) == str(current) and
                    info.st_uid == 0 and
                    (not info.st_mode & 0o022 or platform_parent and info.st_gid == 80 and
                     stat.S_IMODE(info.st_mode) == 0o775) and
                    (stat.S_ISDIR(info.st_mode) if is_dir else stat.S_ISREG(info.st_mode) and
                     info.st_nlink == 1 and 0 < info.st_size <= maximum), 'compiler-custody')
            fd = os.open(current, os.O_RDONLY | os.O_NOFOLLOW |
                         (os.O_DIRECTORY if is_dir else os.O_NONBLOCK))
            before = self.stamp(current, info)
            self.held[current] = (fd, before)
            require(self.stamp(current, os.fstat(fd)) == before, 'compiler-custody')
        self.stable()
        return self.held[path][0]

    def stable(self):
        for path, (fd, before) in self.held.items():
            require(self.stamp(path, os.lstat(path)) == before and
                    self.stamp(path, os.fstat(fd)) == before and
                    os.path.realpath(path) == str(path), 'compiler-custody')

    def close(self):
        for fd, _ in self.held.values():
            os.close(fd)
        self.held.clear()


def run(argv):
    global STAGE
    require(len(argv) in (2, 4) and argv[0] == "--input" and
            (len(argv) == 2 or argv[2:] == ["--produce", "--confirm-reviewed-shared-admin-native-producer"]), "schema")
    input_path = Path(argv[1])
    info = os.lstat(input_path)
    require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600, "custody")
    raw = public_bytes(input_path, 16384)
    value = parse(raw)
    contract = parse(public_bytes(SCHEMA))
    validate(value, contract)
    result = {"kind": "aglit-customer-mac-shared-admin-native-plan-v1", "state": "plan-only",
              "credentialPolicy": POLICY, "sourceCommit": value["toolingSourceCommit"],
              "inputSha256": sha(raw), **READY_FALSE}
    validate(result, contract["$defs"]["plan"])
    if len(argv) == 2:
        return result
    STAGE = "platform"
    require(platform.system() == "Darwin" and platform.machine() == "arm64" and
            os.getuid() == os.geteuid() == 501, "platform")
    ctx = guards(900)
    # Native child supervision is retained across all compile/sign/verification
    # phases. Interrupted output is preserved and is never resumed in place.
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, ctx["abort"])
    ctx["ENV"].update(HOME="/Users/admin", USER="admin", LOGNAME="admin")
    custody = ctx["Custody"](501)
    compiler_custody = AppleToolchainCustody()
    try:
        require(ctx["command"](["/usr/sbin/sysctl", "-n", "hw.model"]).strip() == b"VirtualMac2,1", "platform")
        STAGE = "queue"
        require(os.environ.get("AGLIT_DEPLOY_WORK_DIR") in (None, "/Users/admin/.aglit-ai/deploy/aglit-ai") and
                os.getpriority(os.PRIO_PROCESS, 0) == 19 and os.environ.get("AGLIT_LOW_RESOURCE_SERIALIZE") == "1", "queue")
        ctx["queues"](custody, 501)
        require(ctx["read"](custody.hold(input_path, maximum=16384), 16384) == raw, "custody")
        STAGE = "source"
        source_closure(ctx, custody, value["toolingSourceCommit"], ["scripts/vm/mac/" + Path(__file__).name])
        job = Path(value["jobDirectory"])
        root = job.parent
        root_fd = custody.hold(root, directory=True)
        require(os.fstat(root_fd).st_uid == 501 and stat.S_IMODE(os.fstat(root_fd).st_mode) == 0o700 and
                not os.path.lexists(job), "custody")
        agent = ctx["read"](custody.hold(Path(value["guestAgentFile"])), 128 * 1024 * 1024)
        require(sha(agent) == AGENT_SHA256, "artifact")
        ctx["signed_vendor"](agent)
        # Namespace reservation precedes the first child: a failed job has durable
        # public identity and cannot be silently retried over uncertain output.
        os.mkdir(job, 0o700)
        new_file(job / "pending.json", (json.dumps(result, sort_keys=True) + "\n").encode(), 0o600)
        unsigned = job / "unsigned"
        source = job / "source"
        cache = job / "module-cache"
        for directory in (unsigned, source, cache):
            os.mkdir(directory, 0o700)
        for name in SOURCES:
            new_file(source / Path(name).name, ctx["read"](custody.hold(REPO / name), 1048576), 0o600)
            custody.hold(source / Path(name).name, maximum=1048576)
        STAGE = "compiler-discovery"
        compiler = ctx["command"](["/usr/bin/xcrun", "--find", "swiftc"]).strip().decode("ascii")
        compiler_real = str(Path(compiler).resolve(strict=True))
        compiler_link = os.lstat(compiler)
        compiler_stamp = ctx["full_stamp"](compiler_link)
        require(compiler_link.st_uid == 0 and (stat.S_ISREG(compiler_link.st_mode) or stat.S_ISLNK(compiler_link.st_mode)) and
                str(Path(compiler).parent.resolve(strict=True)) == str(Path(compiler).parent), "compiler")
        sdk = str(Path(ctx["command"](["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]).strip().decode("ascii")).resolve(strict=True))
        validate(compiler, contract["$defs"]["compilation"]["properties"]["compilerPath"])
        validate(sdk, contract["$defs"]["compilation"]["properties"]["sdkPath"])
        validate(compiler_real, contract["$defs"]["compilation"]["properties"]["compilerRealPath"])
        # Xcode 26.2 resolves swiftc to a 352,562,416-byte Apple frontend.
        # Keep a finite admission bound without rejecting the installed compiler.
        STAGE = "compiler-custody"
        compiler_fd = compiler_custody.hold(Path(compiler_real))
        def compiler_stable():
            require(ctx["full_stamp"](os.lstat(compiler)) == compiler_stamp and
                    str(Path(compiler).resolve(strict=True)) == compiler_real, "custody")
            custody.stable()
            compiler_custody.stable()
        compiler_stable()
        STAGE = "compiler-signature"
        ctx["command"](["/usr/bin/codesign", "--verify", "--strict", "-R", "=anchor apple", compiler_real], seconds=120)
        sdk_fd = compiler_custody.hold(Path(sdk), directory=True)
        require(os.fstat(sdk_fd).st_uid == 0, "compiler")
        version = ctx["command"]([compiler, "--version"])
        compiler_stable()
        outputs = {}
        STAGE = "native-compilation"
        for name, files in HELPER_SOURCES.items():
            args = [compiler, "-parse-as-library", "-O", "-target", TARGET, "-sdk", sdk,
                    "-module-cache-path", str(cache), "-o", str(unsigned / name),
                    *[str(source / Path(file).name) for file in files]]
            compiler_stable()
            ctx["command"](args, seconds=240)
            compiler_stable()
            data = ctx["read"](custody.hold(unsigned / name, maximum=1048576), 1048576)
            outputs[name] = {"compilerExitCode": 0, "binarySha256": sha(data), "binaryBytes": len(data),
                             "codePrefixSha256": ctx["macho"](data, 16777228, 0),
                             "compilerArgumentsSha256": sha(json.dumps(args, separators=(",", ":")).encode())}
        source_closure(ctx, custody, value["toolingSourceCommit"], ["scripts/vm/mac/" + Path(__file__).name])
        manifest = {"kind": "aglit-customer-mac-shared-admin-compilation-v1", "credentialPolicy": POLICY,
                    "sourceCommit": value["toolingSourceCommit"], "sourceHashes": SOURCES, "target": TARGET,
                    "nativeUid": 501, "nativeModel": "VirtualMac2,1", "compilerPath": compiler,
                    "compilerVersionSha256": sha(version), "compilerRealPath": compiler_real,
                    "compilerBinarySha256": ctx["digest"](compiler_fd), "sdkPath": sdk, "outputs": outputs,
                    "guestAgentUnsignedSha256": AGENT_SHA256,
                    "guestAgentSourceCommit": ctx["VENDOR_COMMIT"], **READY_FALSE}
        validate(manifest, contract["$defs"]["compilation"])
        STAGE = "standalone-worker-signing"
        standalone_worker = sign_standalone_worker(ctx, custody, job,
            ctx["read"](custody.hold(unsigned / "customer-guest-enrollment"), 1048576),
            outputs["customer-guest-enrollment"])
        manifest_raw = (json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n").encode()
        standalone_receipt = {"kind": "aglit-customer-shared-admin-standalone-worker-v1",
            "credentialPolicy": POLICY, "compilationManifestSha256": sha(manifest_raw),
            "unsignedBinarySha256": outputs["customer-guest-enrollment"]["binarySha256"],
            "codePrefixSha256": outputs["customer-guest-enrollment"]["codePrefixSha256"],
            "signedBinarySha256": sha(standalone_worker), "infoPlistBound": False,
            "sealedResourcesBound": False, "strictRelocatedSignatureVerified": True,
            "helpersExecuted": False, "distributionEligible": False}
        validate(standalone_receipt, contract["$defs"]["standaloneWorker"])
        standalone_raw = (json.dumps(standalone_receipt, sort_keys=True, separators=(",", ":")) + "\n").encode()
        bundle = job / BUNDLE_NAME
        for directory in (bundle, bundle / "Contents", bundle / "Contents/MacOS", bundle / "Contents/Helpers",
                          bundle / "Contents/Resources", bundle / "Contents/Resources/Standalone"):
            os.mkdir(directory, 0o700)
        binaries = {}
        for name in [*HELPER_SOURCES, "tart-guest-agent"]:
            destination = bundle / "Contents" / ("MacOS" if name == "customer-guest-enrollment" else "Helpers") / name
            data = agent if name == "tart-guest-agent" else ctx["read"](custody.hold(unsigned / name), 1048576)
            new_file(destination, data, 0o755)
            binaries[name] = destination
        new_file(bundle / "Contents/Resources" / MANIFEST, manifest_raw, 0o600)
        new_file(bundle / "Contents/Resources" / STANDALONE_RECEIPT, standalone_raw, 0o600)
        new_file(bundle / "Contents/Resources" / STANDALONE_WORKER, standalone_worker, 0o755)
        for name in ("customer-guest-pristine-enrollment-v3.schema.json", "customer-mac-desktop-continuation-v3.schema.json"):
            new_file(bundle / "Contents/Resources" / name, public_bytes(source / name), 0o644)
        new_file(bundle / "Contents/Info.plist", plistlib.dumps({"CFBundleIdentifier": IDENTIFIER,
                 "CFBundleExecutable": "customer-guest-enrollment", "CFBundlePackageType": "BNDL", "CFBundleVersion": "1",
                 "CFBundleShortVersionString": "1.0.0", "AglitSourceCommit": value["toolingSourceCommit"],
                 "AglitCredentialPolicy": POLICY}), 0o644)
        STAGE = "native-signing"
        sign = ["/usr/bin/codesign", "--force", "--sign", IDENTITY, "--options", "runtime", "--timestamp"]
        # All source and unsigned descriptors stay held, but signing uses fresh
        # copies. Never mutate an admitted artifact or an old compilation packet.
        for name in ("tart-guest-agent", "customer-guest-desktop-observer", "customer-mac-vnc-client"):
            custody.stable()
            ctx["command"](sign + [str(binaries[name])], seconds=120)
        custody.stable()
        ctx["command"](sign + [str(bundle)], seconds=120)
        STAGE = "admission"
        sealed, signed = admit_bundle(ctx, custody, bundle, sha(manifest_raw), value["toolingSourceCommit"])
        require(sealed == manifest, "artifact")
        result.update(kind="aglit-customer-mac-shared-admin-native-result-v1", state="publisher-sealed",
                      compilationManifestSha256=sha(manifest_raw),
                      standaloneWorkerAdmissionSha256=sha(standalone_raw),
                      signedBinarySha256={name: sha(data) for name, data in signed.items()})
        validate(result, contract["$defs"]["result"])
        custody.stable()
        new_file(job / "receipt.json", (json.dumps(result, sort_keys=True) + "\n").encode(), 0o600)
        return result
    finally:
        compiler_custody.close()
        custody.close()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(run(sys.argv[1:]), sort_keys=True))
    except Exception:
        # Native child logs, paths, errors and keychain diagnostics are not
        # public evidence. Failed namespace and exact outputs remain preserved.
        print(json.dumps({"kind": "aglit-customer-mac-shared-admin-native-failed-v1", "phase": STAGE,
                          "distributionEligible": False}), file=sys.stderr)
        sys.exit(1)
