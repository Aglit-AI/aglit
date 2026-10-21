#!/usr/bin/env python3
"""NEW shared-admin Data-only factory bootstrap; legacy bytes stay untouched.

Plan default. Actual install retains original custody/queue/native Tart/disk,
pristine Data and cleanup guards. It never starts a VM or creates an account.
"""
import base64
import fcntl
import json
import os
from pathlib import Path
import platform
import plistlib
import pwd
import re
import signal
import stat
import sys
import uuid
from customer_shared_admin_native import (
    HERE, POLICY, REPO, SOURCES, STANDALONE_RECEIPT, admit_bundle, guards,
    native_signature, new_file, parse, public_bytes, require, sha,
    source_closure, standalone_worker_signature, validate,
)
SCHEMA = HERE / "customer-factory-shared-admin-offline.schema.json"
WORKER_SCHEMA = HERE / "customer-guest-pristine-enrollment-v3.schema.json"
STAGE = "schema"
SSH_POLICY = ("HostKey /etc/ssh/ssh_host_ed25519_key\nAllowUsers admin\nAuthenticationMethods publickey\n"
              "PubkeyAuthentication yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n"
              "PermitUserEnvironment no\nPermitUserRC no\nAllowAgentForwarding no\nX11Forwarding no\n"
              "Subsystem sftp /usr/libexec/sftp-server\n").encode()


def validate_output(value, name):
    rule = parse(public_bytes(SCHEMA))["$defs"][name]
    validate(value, rule)


def admit_worker_source(ctx, custody, worker_commit, tooling_commit):
    # A tooling-only correction must not relabel an existing signed compiler
    # receipt. Admit an older worker only when every fixed versioned source is
    # identical to the held, source-admitted current checkout and pinned digest.
    git = ["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false",
           "-c", "safe.directory=" + str(REPO)]
    ctx["command"](git + ["merge-base", "--is-ancestor", worker_commit, tooling_commit])
    for name, digest in SOURCES.items():
        current = ctx["read"](custody.hold(REPO / name, maximum=1048576), 1048576)
        worker = ctx["command"](git + ["cat-file", "blob", worker_commit + ":" + name])
        tooling = ctx["command"](git + ["cat-file", "blob", tooling_commit + ":" + name])
        require(current == worker == tooling and sha(current) == digest, "source")
    custody.stable()


def run(argv):
    global STAGE
    require(len(argv) in (2, 4) and argv[0] == "--input" and
            (len(argv) == 2 or argv[2:] == ["--install", "--confirm-pristine-data-bootstrap"]), "schema")
    input_path = Path(argv[1])
    ctx = guards(600)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, ctx["abort"])
    initial = ctx["Custody"](os.getuid())
    try:
        info = os.lstat(input_path)
        require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600, "custody")
        input = parse(ctx["read"](initial.hold(input_path, maximum=16384), 16384))
        validate(input, parse(public_bytes(SCHEMA)))
        for name in ("factoryDirectory", "nativeBundleDirectory", "tartApplication"):
            require(os.path.normpath(input[name]) == input[name], "schema")
    finally:
        initial.close()
    result = {"kind": "aglit-customer-mac-shared-admin-offline-v1", "state": "plan-only", "toolingSourceCommit": input["toolingSourceCommit"],
              "normalBootPerformed": False, "nativeSecurityVerified": False, "firstGuiLoginVerified": False,
              "postLoginVolumeOwnershipVerified": False, "coldCloneProven": False, "runtimeReady": False,
              "modelAccountsCopied": False, "distributionEligible": False, "credentialPolicy": POLICY}
    if len(argv) == 2:
        validate_output(result, "plan")
        return result
    STAGE = "platform"
    require(platform.system() == "Darwin" and platform.machine() == "arm64" and os.getuid() == os.geteuid() == 0, "platform")
    factory = Path(input["factoryDirectory"])
    owner = os.lstat(factory).st_uid
    require(factory.name.startswith("customer-mac-factory-"), "custody")
    factory_id = factory.name[len("customer-mac-factory-"):]
    require(owner >= 501 and stat.S_IMODE(os.lstat(factory).st_mode) == 0o700 and
            str(uuid.UUID(factory_id)) == factory_id and uuid.UUID(factory_id).version == 4 and
            factory.parent == Path(pwd.getpwuid(owner).pw_dir) / ".aglit-ai/purgeable-artifacts", "custody")
    # The public signed bundle may be transported from the native signer, but
    # installation admits it only from this factory owner's actual artifact root.
    # A caller-selected home or another account's directory grants no authority.
    native_bundle = Path(input["nativeBundleDirectory"])
    require(native_bundle.parent.parent == factory.parent, "custody")
    custody = ctx["Custody"](owner)
    whole = mounted = media = None
    output = None
    try:
        custody.hold(factory, directory=True)
        parent = custody.hold(factory.parent, directory=True)
        require(os.fstat(parent).st_uid == owner and stat.S_IMODE(os.fstat(parent).st_mode) == 0o700, "custody")
        ctx["queues"](custody, owner)
        os.setpriority(os.PRIO_PROCESS, 0, 19)
        require(os.getpriority(os.PRIO_PROCESS, 0) == 19, "queue")
        STAGE = "source"
        source_closure(ctx, custody, input["toolingSourceCommit"], [
            "scripts/vm/mac/" + Path(__file__).name, "scripts/vm/mac/" + SCHEMA.name,
            *["scripts/vm/mac/" + name for name in ctx["PREPARATION_SOURCES"]],
            *ctx["PREPARATION_V2_IMPORTS"], *ctx["PREPARATION_V3_IMPORTS"], *ctx["PREPARATION_V4_IMPORTS"]])
        admit_worker_source(ctx, custody, input["workerSourceCommit"], input["toolingSourceCommit"])
        source = {name: sha(ctx["read"](custody.hold(REPO / name), 1048576)) for name in SOURCES}
        birth_fd = custody.hold(factory / "factory-birth.json", maximum=65536)
        preparation_fd = custody.hold(factory / "factory-preparation.json", maximum=65536)
        require(all(os.fstat(fd).st_uid == owner and stat.S_IMODE(os.fstat(fd).st_mode) == 0o600
                    for fd in (birth_fd, preparation_fd)), "custody")
        birth = ctx["read"](birth_fd, 65536)
        preparation = ctx["read"](preparation_fd, 65536)
        require(sha(birth) == input["factoryBirthSha256"] and sha(preparation) == input["factoryPreparationSha256"], "source")
        birth, preparation = ctx["object_json"](birth), ctx["object_json"](preparation)
        ctx["preparation_artifacts"](custody, factory, input, birth, preparation)
        vm = preparation["vmName"]
        require(re.fullmatch(r"aglit-customer-factory-[0-9a-f-]{36}", vm), "source")
        home = factory / "tart-home"
        custody.hold(home, directory=True)
        require(set(os.listdir(home / "vms")) == {vm}, "pristine")
        directory = home / "vms" / vm
        require(set(os.listdir(directory)) == {"config.json", "disk.img", "nvram.bin"}, "pristine")
        config = directory / "config.json"
        config_fd = custody.hold(config, maximum=65536, writable=True)
        # Tart PIDLock uses whole-file POSIX F_SETLK, not BSD flock. Keep this
        # one deduplicated FD open through detach; closing another FD releases it.
        fcntl.lockf(config_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        disk = directory / "disk.img"
        disk_fd = custody.hold(disk, maximum=256 * 1024 ** 3)
        nvram_fd = custody.hold(directory / "nvram.bin", maximum=64 * 1024 ** 2)
        require(ctx["digest"](config_fd) == input["configurationSha256"] and ctx["digest"](disk_fd) == input["diskSha256"] and
                ctx["digest"](nvram_fd) == input["nvramSha256"], "source")
        configuration = ctx["object_json"](ctx["read"](config_fd, 65536))
        require(configuration.get("os") == "darwin" and configuration.get("arch") == "arm64" and
                configuration.get("diskFormat", "raw") == "raw" and
                re.fullmatch(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}", configuration.get("macAddress", "")) and
                int(configuration["macAddress"][:2], 16) & 3 == 2, "source")
        identifier = base64.b64decode(configuration.get("ecid", ""), validate=True)
        require(0 < len(identifier) <= 1024, "source")
        tart = Path(input["tartApplication"]) / "Contents/MacOS/tart"
        require(ctx["digest"](custody.hold(tart)) == input["tartExecutableSha256"] == preparation.get("tartExecutableSha256"), "artifact")
        ctx["command"](["/usr/bin/codesign", "--verify", "--deep", "--strict", "-R", ctx["TART"], input["tartApplication"]])
        require(re.search(rb"(?:^|\s)2\.32\.1(?:\s|$)", ctx["command"]([str(tart), "--version"])), "artifact")
        STAGE = "publisher-admission"
        compilation, sealed_binaries = admit_bundle(ctx, custody, native_bundle,
            input["nativeCompilationManifestSha256"], input["workerSourceCommit"])
        standalone_admission_sha256 = sha(ctx["read"](custody.hold(
            native_bundle / "Contents/Resources" / STANDALONE_RECEIPT, maximum=65536), 65536))
        binaries = {name: sealed_binaries[name] for name in ("customer-guest-enrollment", "tart-guest-agent")}
        boot = ctx["daemon"]("ai.aglit.customer-bootstrap", ["/usr/local/libexec/aglit-customer/tart-guest-agent", "--run-rpc",
                       "--exec-wrapper=/usr/local/libexec/aglit-customer/customer-guest-enrollment", "--exec-wrapper=--rpc-gate"])
        ssh = ctx["daemon"]("ai.aglit.customer-ssh", ["/usr/sbin/sshd", "-D", "-e", "-f", "/private/etc/ssh/aglit_customer_sshd_config"], ssh=True)
        recipe = sha(json.dumps({"source": source, "standaloneWorkerAdmissionSha256": standalone_admission_sha256,
                                "vendor": ctx["VENDOR_COMMIT"], "vendorCode": ctx["VENDOR_CODE"],
                                "boot": sha(boot), "sshService": sha(ssh), "sshPolicy": sha(SSH_POLICY)}, sort_keys=True).encode())
        manifest = {"kind": "aglit-customer-mac-pristine-factory-v3", "setupMode": "pristine-first-boot", "credentialPolicy": POLICY, "factoryId": factory_id,
                    "factoryMac": configuration["macAddress"], "factoryVZIdentifierSha256": sha(identifier),
                    "factoryConfigurationSha256": input["configurationSha256"], "workerSourceCommit": input["workerSourceCommit"],
                    "workerSha256": sha(binaries["customer-guest-enrollment"]), "workerSchemaSha256": source["scripts/vm/mac/" + WORKER_SCHEMA.name],
                    "guestAgentSourceCommit": ctx["VENDOR_COMMIT"], "guestAgentSha256": sha(binaries["tart-guest-agent"]),
                    "servicePlistSha256": sha(boot), "sshServicePlistSha256": sha(ssh), "sshConfigSha256": sha(SSH_POLICY), "factoryRecipeSha256": recipe}
        custody.stable()
        output = factory / ("offline-bootstrap-" + str(uuid.uuid4()))
        os.mkdir(output, 0o700)
        mount = output / "data"
        os.mkdir(mount, 0o700)
        pending_fd = os.open(output / "pending.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            os.write(pending_fd, (json.dumps({"kind": result["kind"], "state": "pending", "distributionEligible": False}) + "\n").encode())
            os.fsync(pending_fd)
        finally:
            os.close(pending_fd)
        STAGE = "owned-data-only-write"
        custody.allow_disk_mutation(disk)
        attachment = plistlib.loads(ctx["command"](["/usr/bin/hdiutil", "attach", "-nomount", "-readwrite", "-owners", "on", "-imagekey", "diskimage-class=CRawDiskImage", "-plist", str(disk)]))
        # Capture the owned whole device before any later volume admission fails.
        whole = ctx["attached_whole"](attachment)
        media = ctx["media_identity"](whole)
        whole, data, volume_group = ctx["owned_volumes"](attachment)
        device = ctx["volume_id"](data["DeviceIdentifier"])
        ctx["command"](["/usr/sbin/diskutil", "mount", "nobrowse", "-mountOptions", "owners", "-mountPoint", str(mount), device])
        mounted = mount
        require(os.path.ismount(mount), "volume")
        info = plistlib.loads(ctx["command"](["/usr/sbin/diskutil", "info", "-plist", device]))
        ctx["owned_data_mount"](info, mount, device, data)
        custody.hold(mount, directory=True)
        ctx["pristine_data"](custody, mount, device)
        public_files = {"usr/local/libexec/aglit-customer/" + name: (data, 0o755) for name, data in binaries.items()}
        public_files.update({"usr/local/libexec/aglit-customer/" + WORKER_SCHEMA.name: (ctx["read"](custody.hold(WORKER_SCHEMA), 1024 * 1024), 0o644),
                             "Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist": (boot, 0o644),
                             "Library/LaunchDaemons/ai.aglit.customer-ssh.plist": (ssh, 0o644),
                             "private/var/db/aglit-customer-factory/manifest.json": (json.dumps(manifest, separators=(",", ":")).encode() + b"\n", 0o600)})
        # New fixed policy path avoids replacing any preexisting Apple file.
        public_files["private/etc/ssh/aglit_customer_sshd_config"] = (SSH_POLICY, 0o644)
        for relative, (data, mode) in public_files.items():
            ctx["write_data"](custody, mount, relative, data, mode)
        STAGE = "installed-flat-signature-admission"
        # Verify at the actual mounted guest path before sealing an offline
        # receipt. Checking the original bundle main executable is insufficient.
        standalone_worker_signature(ctx, mount / "usr/local/libexec/aglit-customer/customer-guest-enrollment")
        native_signature(ctx, mount / "usr/local/libexec/aglit-customer/tart-guest-agent", ("arm64", "x86_64"))
        custody.stable()
        custody.release_below(mount)
        require(ctx["media_identity"](whole, cleanup=True) == media, "cleanup")
        ctx["command"](["/usr/sbin/diskutil", "unmount", device], cleanup=True)
        mounted = None
        require(ctx["media_identity"](whole, cleanup=True) == media, "cleanup")
        ctx["command"](["/usr/bin/hdiutil", "detach", whole], cleanup=True)
        whole = None
        custody.stable()
        result.update(state="installed-offline", factoryId=factory_id, vmName=vm, beforeDiskSha256=input["diskSha256"],
                      afterDiskSha256=ctx["digest"](disk_fd), configurationSha256=input["configurationSha256"], nvramSha256=input["nvramSha256"],
                      factoryVZIdentifierSha256=sha(identifier), dataVolumeUUID=ctx["guid"](info["VolumeUUID"]), volumeGroupUUID=volume_group,
                      factoryRecipeSha256=recipe, files={name: sha(data) for name, (data, _) in public_files.items()},
                      standaloneWorkerAdmissionSha256=standalone_admission_sha256, standaloneRelocationSignatureVerified=True,
                      accountCreated=False, cryptoUserPresent=False)
        custody.stable()
        validate_output(result, "receipt")
        receipt = output / "receipt.json"
        fd = os.open(receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            os.write(fd, (json.dumps(result, sort_keys=True) + "\n").encode())
            os.fsync(fd)
        finally:
            os.close(fd)
        return result
    finally:
        custody.release_below(mounted) if mounted else None
        if mounted is not None:
            try:
                require(whole is not None and media is not None and ctx["media_identity"](whole, cleanup=True) == media, "cleanup")
                ctx["command"](["/usr/sbin/diskutil", "unmount", str(mounted)], cleanup=True)
                mounted = None
            except Exception:
                pass
        if whole is not None:
            try:
                require(media is not None and ctx["media_identity"](whole, cleanup=True) == media, "cleanup")
                ctx["command"](["/usr/bin/hdiutil", "detach", whole], cleanup=True)
                whole = None
            except Exception:
                pass
        custody.close()
        # Interrupted/failed output and exact disk are deliberately preserved.
        # If native attach returned no parseable device, cleanup is unknown and
        # no image or runtime admission exists; the owner must recover it in place.


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(run(sys.argv[1:]), sort_keys=True))
    except Exception:
        print(json.dumps({"kind": "aglit-customer-mac-shared-admin-offline-failed-v1", "phase": STAGE,
                          "distributionEligible": False}), file=sys.stderr)
        sys.exit(1)
