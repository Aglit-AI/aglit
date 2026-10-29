#!/usr/bin/env python3
"""Explicit privileged, owned Data-only bootstrap; never starts a VM or reads auth."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import pwd
import re
import selectors
import signal
import stat
import struct
import subprocess
import sys
import time
import uuid

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SCHEMA = HERE / "customer-factory-offline-bootstrap.schema.json"
WORKER_SCHEMA = HERE / "customer-guest-pristine-enrollment.schema.json"
WORKER_SOURCES = ("customer-guest-pristine-enrollment.swift", "customer-guest-pristine-enrollment-native.swift", WORKER_SCHEMA.name)
PREPARATION_SCHEMA = HERE / "customer-factory-preparation.schema.json"
PREPARATION_SOURCES = ("prepare-customer-factory.cjs", "clone-customer-restore.c",
                       "customer-factory-input.schema.json", PREPARATION_SCHEMA.name,
                       "customer-factory-qualification/build-supervision.cjs")
PREPARATION_V2_IMPORTS = (
    "scripts/vm/mac/customer-factory-qualification/capacity.cjs",
    "scripts/vm/mac/customer-factory-qualification/build-contract.cjs",
    "scripts/vm/mac/customer-factory-qualification/build-input.schema.json",
    "scripts/vm/mac/customer-factory-qualification/input.schema.json",
    "scripts/vm/mac/customer-factory-qualification/input-shared-admin-v1.schema.json",
    "scripts/vm/mac/customer-desktop-signing.schema.json",
    "scripts/deploy/customer-controller-restore.schema.json",
    "scripts/deploy/customer-mac-factory-bundle.cjs",
    "scripts/deploy/customer-mac-factory-bundle.schema.json",
    "packages/desktop-app/electron/customer-mac-factory-consumer.schema.json",
    "packages/host-app/electron/customer-mac-factory-consumer-v3.schema.json",
)
PREPARATION_V3_IMPORTS = ("scripts/vm/mac/customer-factory-input-v3.schema.json",)
PREPARATION_V4_IMPORTS = ("scripts/vm/mac/customer-factory-input-v4.schema.json",)
SOURCE_FILES = [Path(__file__).name, SCHEMA.name, WORKER_SCHEMA.name,
                "customer-guest-pristine-enrollment.swift", "customer-guest-pristine-enrollment-native.swift",
                *PREPARATION_SOURCES]
AGLIT = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"'
TART = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"'
VENDOR_COMMIT = "26268c6d77d1c1059cd4a0fb88ae170c64cd2d9a"
VENDOR_CODE = {16777223: (3, "7feb7eba8714a2ddbca5bd2105d839be64dae37d101eb56243e9b61987146046"),
               16777228: (0, "d2ef39e0947ca199c187aa38d21be30cbf83aa4c4618856e3360446ee784ba88")}
PUBLIC_ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": "/var/root", "USER": "root",
              "LOGNAME": "root", "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8"}
ENV = {**PUBLIC_ENV, "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_LAZY_FETCH": "1", "GIT_NO_REPLACE_OBJECTS": "1",
       "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}
SSH_POLICY = ("HostKey /etc/ssh/ssh_host_ed25519_key\nAllowUsers aglit\nAuthenticationMethods publickey\n"
              "PubkeyAuthentication yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n"
              "PermitUserEnvironment no\nPermitUserRC no\nAllowAgentForwarding no\nX11Forwarding no\n"
              "Subsystem sftp /usr/libexec/sftp-server\n").encode()
DEADLINE = time.monotonic() + 600
ABORTED = False
ACTIVE = None
SUPERVISOR = os.getppid()


def reject(category="guard"):
    raise RuntimeError(category)


def require(value, category="guard"):
    if not value:
        reject(category)


def interrupted():
    require(not ABORTED and time.monotonic() < DEADLINE, "deadline")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def full_stamp(info, mutable=False):
    fixed = (info.st_dev, info.st_ino, info.st_uid, info.st_gid, info.st_mode)
    return fixed if stat.S_ISDIR(info.st_mode) else fixed + (info.st_nlink, info.st_size) + (() if mutable else (info.st_mtime_ns, info.st_ctime_ns))


class Custody:
    def __init__(self, owner):
        self.owner, self.held = owner, {}

    def hold(self, path, directory=False, maximum=128 * 1024 ** 2, writable=False, mutable=False):
        path = Path(path)
        require(path.is_absolute() and os.path.normpath(str(path)) == str(path), "custody")
        for current in [Path("/"), *reversed(path.parents), path]:
            if current in self.held:
                continue
            info = os.lstat(current)
            is_dir = current != path or directory
            sticky = str(current) == "/private/tmp" and info.st_uid == 0 and info.st_mode & stat.S_ISVTX
            require(not stat.S_ISLNK(info.st_mode) and os.path.realpath(current) == str(current) and
                    info.st_uid in (0, self.owner) and (not info.st_mode & 0o022 or sticky) and
                    (stat.S_ISDIR(info.st_mode) if is_dir else stat.S_ISREG(info.st_mode) and
                     info.st_nlink == 1 and 0 < info.st_size <= maximum), "custody")
            flags = (os.O_RDWR if writable and current == path else os.O_RDONLY) | os.O_NOFOLLOW
            flags |= os.O_DIRECTORY if is_dir else os.O_NONBLOCK
            fd = os.open(current, flags)
            before = full_stamp(info, mutable and current == path)
            if full_stamp(os.fstat(fd), mutable and current == path) != before:
                os.close(fd)
                reject("custody")
            self.held[current] = [fd, before, mutable and current == path]
        self.stable()
        return self.held[path][0]

    def stable(self, cancel=True):
        if cancel:
            interrupted()
        for name, (fd, before, mutable) in self.held.items():
            require(full_stamp(os.lstat(name), mutable) == before and full_stamp(os.fstat(fd), mutable) == before and
                    os.path.realpath(name) == str(name), "custody")

    def allow_disk_mutation(self, path):
        entry = self.held[Path(path)]
        entry[1], entry[2] = full_stamp(os.fstat(entry[0]), True), True

    def release_below(self, path):
        for name in list(self.held):
            if name == path or path in name.parents:
                os.close(self.held.pop(name)[0])

    def close(self):
        for fd, _, _ in self.held.values():
            os.close(fd)
        self.held.clear()


def read(fd, maximum):
    size = os.fstat(fd).st_size
    require(0 < size <= maximum, "custody")
    result = bytearray()
    while len(result) < size:
        interrupted()
        chunk = os.pread(fd, min(1024 * 1024, size - len(result)), len(result))
        require(chunk, "custody")
        result.extend(chunk)
    return bytes(result)


def digest(fd):
    value, offset = hashlib.sha256(), 0
    while True:
        interrupted()
        chunk = os.pread(fd, 1024 * 1024, offset)
        if not chunk:
            return value.hexdigest()
        offset += len(chunk)
        value.update(chunk)


def object_json(data):
    def pairs(items):
        value = {}
        for key, item in items:
            require(key not in value, "schema")
            value[key] = item
        return value
    return json.loads(data, object_pairs_hook=pairs)


def public_input(data):
    # Same intentionally narrow flat grammar as the native request. No escapes,
    # duplicate keys, nested values or credential/command field can enter.
    require(len(data) <= 16384, "schema")
    text = data.decode("ascii")
    pattern = r'\s*\{\s*"[\x20-\x21\x23-\x5b\x5d-\x7e]+"\s*:\s*"[\x20-\x21\x23-\x5b\x5d-\x7e]*"(?:\s*,\s*"[\x20-\x21\x23-\x5b\x5d-\x7e]+"\s*:\s*"[\x20-\x21\x23-\x5b\x5d-\x7e]*")*\s*\}\s*'
    require(re.fullmatch(pattern, text), "schema")
    result = object_json(data)
    schema = object_json(SCHEMA.read_bytes())
    require(type(result) is dict and set(result) == set(schema["required"]), "schema")
    for key, rule in schema["properties"].items():
        require(type(result[key]) is str and (result[key] == rule["const"] if "const" in rule else re.fullmatch(rule["pattern"], result[key])), "schema")
    for key in ("factoryDirectory", "workerBinary", "workerUnsignedBinary", "workerCompilationReceipt", "guestAgentBinary", "tartApplication"):
        require(os.path.normpath(result[key]) == result[key], "schema")
    require(Path(result["workerBinary"]).name == Path(result["workerUnsignedBinary"]).name == "customer-guest-enrollment" and
            Path(result["workerCompilationReceipt"]).name in ("receipt.json", "compilation-receipt.json") and
            Path(result["guestAgentBinary"]).name == "tart-guest-agent" and Path(result["tartApplication"]).name == "tart.app", "schema")
    return result


def command(args, seconds=30, cleanup=False, allowed=(0,), merge_stderr=False):
    global ACTIVE
    if not cleanup:
        interrupted()
    child = subprocess.Popen(args, cwd=REPO, env=ENV, stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, close_fds=True)
    ACTIVE = child
    output, total = bytearray(), 0
    poll = selectors.DefaultSelector()
    for stream in (child.stdout, child.stderr):
        os.set_blocking(stream.fileno(), False)
        poll.register(stream, selectors.EVENT_READ)
    end = time.monotonic() + seconds
    try:
        while poll.get_map() or child.poll() is None:
            if time.monotonic() >= end or (not cleanup and (ABORTED or time.monotonic() >= DEADLINE)):
                reject("deadline")
            if not cleanup:
                require(os.getppid() == SUPERVISOR, "supervision")
            for key, _ in poll.select(0.1):
                chunk = os.read(key.fd, 4096)
                if not chunk:
                    poll.unregister(key.fileobj)
                    continue
                total += len(chunk)
                require(total <= 1024 * 1024, "output-limit")
                if key.fileobj is child.stdout or merge_stderr:
                    output.extend(chunk)
        require(child.wait(timeout=1) in allowed, "native-exit")
        return bytes(output)
    finally:
        poll.close()
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=2)
        child.stdout.close()
        child.stderr.close()
        ACTIVE = None


def wrapper(custody, pid, relative):
    # Exact native ancestor argv + immutable reviewed launcher bytes, never just
    # caller flags or a fabricated lease row. No values are emitted.
    args = command(["/bin/ps", "-p", str(pid), "-o", "args="]).split()
    require(len(args) >= 2 and Path(os.fsdecode(args[0])).name == "node", "queue")
    file = Path(os.fsdecode(args[1]))
    require(file.is_absolute() and file.name == Path(relative).name and os.path.normpath(str(file)) == str(file), "queue")
    expected = REPO / relative
    require(sha(read(custody.hold(file), 1024 * 1024)) == sha(read(custody.hold(expected), 1024 * 1024)), "queue")
    if file.name == "with-heavy-deploy-lease.js":
        helper = Path("scripts/deploy/heavy-deploy-lease-disk-admission.cjs")
        require(sha(read(custody.hold(file.parent / helper.name), 1024 * 1024)) ==
                sha(read(custody.hold(REPO / helper), 1024 * 1024)), "queue")
    actual_dev = file.parent if file.parent.name == "dev" else file.parent.parent / "dev"
    for name in ("cpu-work-capacity.js",) + (("process-owner-watchdog.js",) if file.name == "low-resource-run.js" else ()):
        require(sha(read(custody.hold(actual_dev / name), 1024 * 1024)) ==
                sha(read(custody.hold(REPO / "scripts/dev" / name), 1024 * 1024)), "queue")


def queues(custody, owner):
    previous = set(custody.held)
    try:
        require(os.environ.get("AGLIT_LOW_RESOURCE_ACTIVE") == "1" and os.environ.get("AGLIT_LOW_RESOURCE_LEASE_HELD") == "1", "queue")
        ancestors, pid = set(), os.getppid()
        for _ in range(32):
            if pid <= 1 or pid in ancestors:
                break
            ancestors.add(pid)
            parent = command(["/bin/ps", "-p", str(pid), "-o", "ppid="]).strip()
            require(re.fullmatch(rb"[0-9]+", parent), "queue")
            pid = int(parent)
        heavy_pid = int(os.environ.get("AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID", "0"))
        require(heavy_pid in ancestors, "queue")
        wrapper(custody, heavy_pid, "scripts/deploy/with-heavy-deploy-lease.js")
        root = os.path.realpath(os.environ.get("AGLIT_HEAVY_DEPLOY_LOCK_ROOT") or Path(os.environ.get("AGLIT_DEPLOY_WORK_DIR") or
                               str(Path(pwd.getpwuid(owner).pw_dir) / ".aglit-ai/deploy/aglit-ai")) / ".deploy-locks")
        heavy = object_json(read(custody.hold(Path(root) / "build.lease/owner.json", maximum=65536), 65536))
        require(heavy.get("pid") == heavy_pid and heavy.get("family") == "build", "queue")
        finite = os.path.realpath(os.environ.get("AGLIT_LOW_RESOURCE_LOCK_ROOT") or os.environ.get("TMPDIR") or "/private/tmp")
        admitted = False
        for uid in set((0, owner)):
            for slot in (0, 1):
                file = Path(finite) / ("aglit-low-resource-%s-%s.lock/owner.json" % (uid, slot))
                if not file.exists():
                    continue
                fd = custody.hold(file, maximum=65536)
                # Never decode the command arguments of another shared queue job.
                prefix = os.pread(fd, 64, 0)
                match = re.match(rb'\{\s*"pid"\s*:\s*([1-9][0-9]*)\s*,', prefix)
                require(match, "queue")
                if int(match[1]) in ancestors:
                    wrapper(custody, int(match[1]), "scripts/dev/low-resource-run.js")
                    admitted = True
                custody.release_below(file)
        require(admitted, "queue")
    finally:
        for name in set(custody.held) - previous:
            os.close(custody.held.pop(name)[0])


def no_entitlements(native, offset, size):
    require(offset + size <= len(native) and size >= 12, "artifact")
    blob = native[offset:offset + size]
    magic, length, count = struct.unpack_from(">III", blob)
    require(magic == 0xfade0cc0 and length <= size and count <= 64 and 12 + count * 8 <= length, "artifact")
    slots = set()
    for index in range(count):
        slot, begin = struct.unpack_from(">II", blob, 12 + index * 8)
        require(slot not in slots and slot not in (5, 7) and 12 + count * 8 <= begin and begin + 8 <= length, "artifact")
        slots.add(slot)
        item, item_size = struct.unpack_from(">II", blob, begin)
        require(item not in (0xfade7171, 0xfade7172) and item_size >= 8 and begin + item_size <= length, "artifact")


def macho(native, cpu, subtype=None, vendor=None):
    require(len(native) >= 32, "artifact")
    magic, actual_cpu, actual_subtype, kind, count, length = struct.unpack_from("<IIIIII", native)
    require(magic == 0xfeedfacf and actual_cpu == cpu and kind == 2 and (subtype is None or actual_subtype == subtype) and
            0 < count <= 128 and length <= 1024 * 1024 and 32 + length <= len(native), "artifact")
    normalized, cursor, signature, linkedit = bytearray(native), 32, None, False
    for _ in range(count):
        require(cursor + 8 <= 32 + length, "artifact")
        kind, size = struct.unpack_from("<II", native, cursor)
        require(size >= 8 and size % 8 == 0 and cursor + size <= 32 + length, "artifact")
        if kind == 0x1d:
            require(signature is None and size == 16, "artifact")
            signature, signature_size = struct.unpack_from("<II", native, cursor + 8)
            require(signature >= 32 + length and signature + signature_size == len(native), "artifact")
            no_entitlements(native, signature, signature_size)
            struct.pack_into("<I", normalized, cursor + 12, 0)
        if kind == 0x19 and native[cursor + 8:cursor + 24] == b"__LINKEDIT\0\0\0\0\0\0":
            require(not linkedit and size == 72, "artifact")
            linkedit = True
            struct.pack_into("<Q", normalized, cursor + 32, 0)
            struct.pack_into("<Q", normalized, cursor + 48, 0)
        cursor += size
    require(cursor == 32 + length and signature is not None and linkedit, "artifact")
    prefix = sha(normalized[:signature])
    if vendor:
        require(prefix == vendor, "artifact")
    return prefix


def signed_vendor(data):
    require(len(data) >= 48 and struct.unpack_from(">II", data) == (0xcafebabe, 2), "artifact")
    seen, ranges = set(), []
    for index in range(2):
        cpu, subtype, offset, size, align = struct.unpack_from(">IIIII", data, 8 + index * 20)
        require(cpu in VENDOR_CODE and cpu not in seen and VENDOR_CODE[cpu][0] == subtype and offset >= 48 and
                size >= 32 and offset + size <= len(data) and align <= 30 and offset % (2 ** align) == 0 and
                not any(offset < end and begin < offset + size for begin, end in ranges), "artifact")
        seen.add(cpu)
        ranges.append((offset, offset + size))
        macho(data[offset:offset + size], cpu, subtype, VENDOR_CODE[cpu][1])
    end = 48
    for begin, finish in sorted(ranges):
        require(not any(data[end:begin]), "artifact")
        end = finish
    require(end == len(data), "artifact")


def signed(file, architectures):
    command(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R", AGLIT, str(file)])
    for arch in architectures:
        output = command(["/usr/bin/codesign", "--display", "--verbose=4", "--arch", arch, str(file)], merge_stderr=True)
        rows = [line for line in output.splitlines() if line.startswith(b"CodeDirectory ")]
        flags = re.search(rb"\bflags=0x([0-9a-f]{1,8})(?:\(|\s|$)", rows[0]) if len(rows) == 1 else None
        require(flags and len(re.findall(rb"\bflags=", rows[0])) == 1 and int(flags[1], 16) & 0x10000 and
                [line for line in output.splitlines() if line.startswith(b"TeamIdentifier=")] == [b"TeamIdentifier=8DVJD3J343"], "artifact")


def daemon(label, arguments, ssh=False):
    value = {"Label": label, "ProgramArguments": arguments, "UserName": "root", "RunAtLoad": not ssh,
             "KeepAlive": True, "WorkingDirectory": "/", "Umask": 63, "EnvironmentVariables": PUBLIC_ENV}
    if ssh:
        value["Disabled"] = True
    return plistlib.dumps(value, fmt=plistlib.FMT_XML, sort_keys=False)


def absent(path):
    try:
        os.lstat(path)
    except FileNotFoundError:
        return
    reject("pristine")


def volume_id(value):
    require(type(value) is str and re.fullmatch(r"disk[0-9]+(?:s[0-9]+)*", value), "volume")
    return value


def guid(value):
    require(type(value) is str and re.fullmatch(r"[a-fA-F0-9-]{36}", value), "volume")
    return str(uuid.UUID(value)).upper()


def group_id(value):
    observed = [value[key] for key in ("APFSVolumeGroupUUID", "VolumeGroupUUID", "APFSVolumeGroupID") if key in value]
    require(observed and len({guid(item) for item in observed}) == 1, "volume")
    return guid(observed[0])


def attached_whole(attachment):
    entities = attachment.get("system-entities")
    require(type(entities) is list and entities and all(type(item) is dict for item in entities), "attach")
    devices = [item["dev-entry"] for item in entities if "dev-entry" in item]
    require(devices and all(type(item) is str and re.fullmatch(r"/dev/disk[0-9]+(?:s[0-9]+)*", item) for item in devices), "attach")
    roots = [item["dev-entry"] for item in entities if item.get("content-hint") == "GUID_partition_scheme" and
             re.fullmatch(r"/dev/disk[0-9]+", item.get("dev-entry", ""))]
    require(len(roots) == 1 and all(not item.get("mount-point") for item in entities), "attach")
    return roots[0]


def owned_volumes(attachment):
    whole = attached_whole(attachment)
    # Admit only the main Apple_APFS partition returned by this attach, never
    # EFI/ISC/Recovery partitions or a global APFS list of the physical host.
    stores = [Path(item["dev-entry"]).name for item in attachment["system-entities"] if item.get("content-hint") == "Apple_APFS" and
              re.fullmatch(re.escape(whole) + r"s[0-9]+", item.get("dev-entry", ""))]
    require(len(stores) == 1, "volume")
    # diskutil apfs list accepts a container, not its physical-store partition.
    # Follow only the pointer returned for this attachment's exact main store;
    # the container must independently report that same sole physical store.
    store = plistlib.loads(command(["/usr/sbin/diskutil", "info", "-plist", stores[0]]))
    require(store.get("DeviceIdentifier") == stores[0] and store.get("Content") == "Apple_APFS", "volume")
    reference = volume_id(store.get("APFSContainerReference"))
    require(re.fullmatch(r"disk[0-9]+", reference), "volume")
    value = plistlib.loads(command(["/usr/sbin/diskutil", "apfs", "list", "-plist", reference]))
    containers = value.get("Containers")
    require(type(containers) is list and len(containers) == 1, "volume")
    container = containers[0]
    physical = container.get("PhysicalStores", container.get("APFSPhysicalStores"))
    require(type(physical) is list and len(physical) == 1 and physical[0].get("DeviceIdentifier") == stores[0], "volume")
    container_device = volume_id(container.get("ContainerReference"))
    require(container_device == reference, "volume")
    volumes = container.get("Volumes")
    require(type(volumes) is list and all(type(item) is dict for item in volumes), "volume")
    data = [item for item in volumes if item.get("Roles") == ["Data"]]
    system = [item for item in volumes if item.get("Roles") == ["System"]]
    require(len(data) == len(system) == 1, "volume")
    groups = []
    for item in data + system:
        device = volume_id(item.get("DeviceIdentifier"))
        require(re.fullmatch(re.escape(container_device) + r"s[0-9]+", device) and not item.get("MountPoint"), "volume")
        # The container list omits volume-group IDs on current macOS. Read the
        # group's native per-volume identity, binding it back to this container
        # and the UUID already observed in its closed volume list.
        info = plistlib.loads(command(["/usr/sbin/diskutil", "info", "-plist", device]))
        require(info.get("DeviceIdentifier") == device and info.get("DeviceNode") == "/dev/" + device and
                info.get("APFSContainerReference") == container_device and not info.get("MountPoint") and
                guid(info.get("VolumeUUID")) == guid(item.get("APFSVolumeUUID")), "volume")
        group = group_id(info)
        if any(key in item for key in ("APFSVolumeGroupUUID", "VolumeGroupUUID", "APFSVolumeGroupID")):
            require(group_id(item) == group, "volume")
        groups.append(group)
    require(len(set(groups)) == 1, "volume")
    return whole, data[0], groups[0]


def media_identity(whole, cleanup=False):
    value = plistlib.loads(command(["/usr/sbin/diskutil", "info", "-plist", whole], cleanup=cleanup))
    require(value.get("DeviceIdentifier") == Path(whole).name and value.get("DeviceNode") == whole and
            type(value.get("DeviceTreePath")) is str and 0 < len(value["DeviceTreePath"]) <= 4096 and
            type(value.get("TotalSize")) is int and value["TotalSize"] > 0, "cleanup")
    return (value["DeviceIdentifier"], value["DeviceNode"], value["DeviceTreePath"], value["TotalSize"])


def data_directory(custody, mount, relative):
    # Hold every existing component before metadata inspection. A guest link or
    # another mounted filesystem cannot redirect an offline read into the host.
    root = custody.hold(mount, directory=True)
    data_device = os.fstat(root).st_dev
    parent = mount
    for part in Path(relative).parts:
        parent = parent / part
        fd = custody.hold(parent, directory=True)
        info = os.fstat(fd)
        require(info.st_uid == 0 and not info.st_mode & 0o022 and info.st_dev == data_device, "pristine")
    return custody.hold(parent, directory=True)


def absent_data(custody, mount, relative):
    parent, fd = mount, custody.hold(mount, directory=True)
    data_device = os.fstat(fd).st_dev
    parts = Path(relative).parts
    for part in parts[:-1]:
        try:
            info = os.stat(part, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            return
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022 and
                info.st_dev == data_device, "pristine")
        parent = parent / part
        fd = custody.hold(parent, directory=True)
        require(os.fstat(fd).st_dev == data_device, "pristine")
    try:
        os.stat(parts[-1], dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return
    reject("pristine")


def pristine_data(custody, mount, device):
    output = command(["/usr/sbin/diskutil", "apfs", "listUsers", device]).decode("ascii").strip()
    require(output in ("No cryptographic users for " + device,
                       "Cryptographic users for " + device + " (0 found)"), "crypto")
    for name in ("private/var/db/.AppleSetupDone", "private/etc/kcpassword", "Users/aglit", "usr/local/libexec/aglit-customer",
                 "private/var/db/aglit-customer-factory", "Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist",
                 "Library/LaunchDaemons/ai.aglit.customer-ssh.plist", "private/etc/ssh/aglit_customer_sshd_config"):
        absent_data(custody, mount, name)
    users = data_directory(custody, mount, "Users")
    require(set(os.listdir(users)) <= {"Shared", ".localized", ".DS_Store"}, "pristine")
    # Names/metadata only: never read an OD record's authentication attributes.
    # The native worker independently proves actual UID absence before enrollment.
    records = data_directory(custody, mount, "private/var/db/dslocal/nodes/Default/users")
    for name in os.listdir(records):
        require(re.fullmatch(r"(?:_[A-Za-z0-9_.-]+|root|daemon|nobody)\.plist", name), "pristine")
        info = os.stat(name, dir_fd=records, follow_symlinks=False)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and not info.st_mode & 0o022 and
                info.st_dev == os.fstat(records).st_dev, "pristine")
    ssh = data_directory(custody, mount, "private/etc/ssh")
    require(not any(re.fullmatch(r"ssh_host_.*_key(?:\.pub)?", name) for name in os.listdir(ssh)), "pristine")
    custody.stable()


def owned_data_mount(info, mount, device, data):
    # diskutil's native plist uses GlobalPermissionsEnabled for "Owners:
    # Enabled". Missing, false or contradictory ownership metadata still denies.
    require(info.get("DeviceIdentifier") == device and info.get("MountPoint") == str(mount) and
            guid(info.get("VolumeUUID")) == guid(data.get("APFSVolumeUUID")) and
            info.get("GlobalPermissionsEnabled") is True and
            ("OwnersEnabled" not in info or info["OwnersEnabled"] is True), "volume")


def write_data(custody, mount, relative, data, mode):
    # All writes are dirfd-relative beneath the held Data volume; no absolute
    # guest symlink, firmlink, mounted System volume or host path is followed.
    require(not relative.startswith("/") and ".." not in Path(relative).parts, "write")
    parent = mount
    for part in Path(relative).parts[:-1]:
        parent = parent / part
        mode_directory = 0o700 if "aglit-customer-factory" in parent.parts else 0o755
        ancestor = custody.hold(parent.parent, directory=True)
        try:
            os.mkdir(part, mode_directory, dir_fd=ancestor)
            new_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=ancestor)
            try:
                os.fchown(new_fd, 0, 0)
                os.fchmod(new_fd, mode_directory)
                os.fsync(new_fd)
            finally:
                os.close(new_fd)
            os.fsync(ancestor)
        except FileExistsError:
            pass
        custody.hold(parent, directory=True)
        require(os.lstat(parent).st_uid == 0 and not os.lstat(parent).st_mode & 0o022 and
                os.lstat(parent).st_dev == os.lstat(mount).st_dev, "write")
    folder = custody.hold(parent, directory=True)
    fd = os.open(Path(relative).name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode, dir_fd=folder)
    try:
        os.fchown(fd, 0, 0)
        os.fchmod(fd, mode)
        offset = 0
        while offset < len(data):
            interrupted()
            count = os.write(fd, data[offset:])
            require(count > 0, "write")
            offset += count
        os.fsync(fd)
        require(os.fstat(fd).st_uid == 0 and os.fstat(fd).st_nlink == 1, "write")
    finally:
        os.close(fd)
    os.fsync(folder)
    file = parent / Path(relative).name
    require(sha(read(custody.hold(file, maximum=128 * 1024 ** 2), 128 * 1024 ** 2)) == sha(data), "write")


def validate_output(value, name):
    contract = object_json(SCHEMA.read_bytes())["$defs"][name]
    require(set(value) == set(contract["required"]), "output")
    for key, rule in contract["properties"].items():
        item = value[key]
        if "const" in rule:
            require(type(item) is type(rule["const"]) and item == rule["const"], "output")
        elif rule.get("type") == "string":
            require(type(item) is str and re.fullmatch(rule["pattern"], item), "output")
        elif rule.get("type") == "object":
            require(type(item) is dict and all(type(file) is str and type(digest) is str and
                    re.fullmatch(rule["additionalProperties"]["pattern"], digest) for file, digest in item.items()), "output")
        else:
            reject("output")


def repo_source_snapshots(custody, commits, names):
    require(all(type(commit) is str and re.fullmatch(r"[0-9a-f]{40}", commit) for commit in commits), "source")
    for name in names:
        require(type(name) is str and not Path(name).is_absolute() and ".." not in Path(name).parts, "source")
        actual = read(custody.hold(REPO / name, maximum=1024 * 1024), 1024 * 1024)
        for commit in commits:
            recorded = command(["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false",
                                "-c", "safe.directory=" + str(REPO), "cat-file", "blob",
                                commit + ":" + name])
            require(actual == recorded, "source")
    custody.stable()


def source_snapshots(custody, commits, names):
    repo_source_snapshots(custody, commits, ["scripts/vm/mac/" + name for name in names])


def closed_record(value, schema, depth=0):
    require(depth <= 4, "schema")
    require(type(value) is dict and set(value) == set(schema["required"]), "schema")
    for key, rule in schema["properties"].items():
        item = value[key]
        if "const" in rule:
            require(type(item) is type(rule["const"]) and item == rule["const"], "schema")
        elif rule["type"] == "string":
            require(type(item) is str and re.fullmatch(rule["pattern"], item), "schema")
        elif rule["type"] == "integer":
            require(type(item) is int and rule["minimum"] <= item <= rule["maximum"], "schema")
        elif rule["type"] == "object":
            closed_record(item, rule, depth + 1)
        else:
            reject("schema")


def preparation_record(custody, file, name):
    fd = custody.hold(file, maximum=65536)
    require(os.fstat(fd).st_uid == custody.owner and stat.S_IMODE(os.fstat(fd).st_mode) == 0o600, "custody")
    raw = read(fd, 65536)
    value = object_json(raw)
    schema = object_json(read(custody.hold(PREPARATION_SCHEMA, maximum=65536), 65536))["$defs"][name]
    closed_record(value, schema)
    custody.stable()
    return raw, value


def preparation_artifacts(custody, factory, input, birth, preparation):
    keys = {"kind", "toolingSourceCommit", "tartVersion", "distributionEligible", "blockers", "operatorPrerequisite",
            "state", "vmName", "appleRestoreSha256", "tartExecutableSha256", "restoreStagingSha256",
            "customerCloneProven", "credentialRotationProven", "sshHostKeyRotationProven"}
    require(type(birth) is dict and type(preparation) is dict, "source")
    preparation_kind = birth.get("kind")
    version_three = preparation_kind == "aglit-customer-mac-factory-preparation-v3"
    version_four = preparation_kind == "aglit-customer-mac-factory-preparation-v4"
    current = preparation_kind in ("aglit-customer-mac-factory-preparation-v2", "aglit-customer-mac-factory-preparation-v3", "aglit-customer-mac-factory-preparation-v4")
    if current:
        keys.add("capacity")
    require(type(birth) is dict and type(preparation) is dict and set(birth) == set(preparation) == keys and
            all(birth[key] == preparation[key] for key in keys - {"state", "capacity"}) and
            preparation_kind in ("aglit-customer-mac-factory-preparation-v1", "aglit-customer-mac-factory-preparation-v2", "aglit-customer-mac-factory-preparation-v3", "aglit-customer-mac-factory-preparation-v4") and birth["state"] == "pending" and
            preparation["state"] == "created-for-operator-setup" and birth["tartVersion"] == "2.32.1" and
            birth["blockers"] == ["reviewed-first-boot-rotation-worker", "clean-image-security-audit", "independent-fresh-clone-rotation-proof"] and
            type(birth["operatorPrerequisite"]) is str and 0 < len(birth["operatorPrerequisite"]) <= 512 and
            all(birth[key] is False for key in ("distributionEligible", "customerCloneProven", "credentialRotationProven", "sshHostKeyRotationProven")) and
            all(type(birth[key]) is str and re.fullmatch(r"[0-9a-f]{64}", birth[key])
                for key in ("appleRestoreSha256", "tartExecutableSha256", "restoreStagingSha256")), "source")
    source_snapshots(custody, (birth["toolingSourceCommit"], input["toolingSourceCommit"]), PREPARATION_SOURCES)
    if current:
        # New capacity code and its closed native source bindings are part of
        # this preparation; historical v1 proofs keep their original source set.
        repo_source_snapshots(custody, (birth["toolingSourceCommit"], input["toolingSourceCommit"]), PREPARATION_V2_IMPORTS)
    if version_three:
        repo_source_snapshots(custody, (birth["toolingSourceCommit"], input["toolingSourceCommit"]), PREPARATION_V3_IMPORTS)
    if version_four:
        repo_source_snapshots(custody, (birth["toolingSourceCommit"], input["toolingSourceCommit"]), PREPARATION_V4_IMPORTS)
    record_name = "importantStagingV4" if version_four else "importantStagingV3" if version_three else "importantStaging" if current else "staging"
    raw, staging = preparation_record(custody, factory / "restore-staging.json", record_name)
    require(sha(raw) == birth["restoreStagingSha256"] and staging["toolingSourceCommit"] == birth["toolingSourceCommit"] and
            staging["appleRestoreSha256"] == birth["appleRestoreSha256"], "source")
    if current:
        schema = object_json(read(custody.hold(PREPARATION_SCHEMA, maximum=65536), 65536))
        capacity_rule = schema["$defs"][record_name]["properties"]["capacity"]
        floor = (16 if version_four else 28 if version_three else 32) * 1024 ** 3
        snapshots = (birth["capacity"], staging["capacity"], preparation["capacity"])
        for snapshot in snapshots:
            closed_record(snapshot, capacity_rule)
            require(snapshot["basis"] == "volume-available-capacity-for-important-usage" and
                    snapshot["requiredImportantBytes"] == 64 * 1024 ** 3 and snapshot["rawFloorBytes"] == floor and
                    snapshot["observedImportantBytes"] >= 64 * 1024 ** 3 and snapshot["observedRawBytes"] >= floor and
                    snapshot["restoreHelper"] == birth["capacity"]["restoreHelper"], "source")
    directory = factory / staging["localPreparationDirectory"]
    folder = custody.hold(directory, directory=True)
    require(os.fstat(folder).st_uid == custody.owner and stat.S_IMODE(os.fstat(folder).st_mode) == 0o700 and
            set(os.listdir(directory)) == {"clone-customer-restore", "compiler.json"} and
            set(os.listdir(factory)) == {"factory-birth.json", "factory-preparation.json", "tart-home", "restore-staging.json", directory.name}, "pristine")
    raw_compiler, compiler = preparation_record(custody, directory / "compiler.json", "compiler")
    source = read(custody.hold(HERE / "clone-customer-restore.c", maximum=65536), 65536)
    helper = custody.hold(directory / "clone-customer-restore", maximum=1024 * 1024)
    info = os.fstat(helper)
    require(sha(raw_compiler) == staging["compilerReceiptSha256"] and
            compiler["toolingSourceCommit"] == birth["toolingSourceCommit"] and
            compiler["cloneSourceSha256"] == staging["cloneSourceSha256"] == sha(source) and compiler["cloneSourceBytes"] == len(source) and
            compiler["cloneHelperSha256"] == staging["cloneHelperSha256"] == digest(helper) and compiler["cloneHelperBytes"] == info.st_size and
            info.st_uid == custody.owner and stat.S_IMODE(info.st_mode) == 0o700, "source")
    custody.stable()


def compiled_worker(custody, input):
    # Only explicit caller paths select held artifacts. The original receipt's
    # outputDirectory/compiler metadata never selects a file or executable.
    receipt_fd = custody.hold(Path(input["workerCompilationReceipt"]), maximum=16384)
    require(os.fstat(receipt_fd).st_uid == custody.owner, "custody")
    raw = read(receipt_fd, 16384)
    require(sha(raw) == input["workerCompilationReceiptSha256"], "source")
    value = object_json(raw)
    schema = object_json(read(custody.hold(SCHEMA, maximum=65536), 65536))["$defs"]["workerCompilationReceipt"]
    closed_record(value, schema)
    require(value["sourceCommit"] == input["workerSourceCommit"], "source")
    source_snapshots(custody, (value["sourceCommit"], input["toolingSourceCommit"]), WORKER_SOURCES)
    actual = {name: sha(read(custody.hold(HERE / name, maximum=1024 * 1024), 1024 * 1024)) for name in WORKER_SOURCES}
    require(actual == value["sourceHashes"], "source")
    unsigned_fd = custody.hold(Path(input["workerUnsignedBinary"]), maximum=1024 * 1024)
    require(os.fstat(unsigned_fd).st_uid == custody.owner, "custody")
    unsigned = read(unsigned_fd, 1024 * 1024)
    require(len(unsigned) == value["binaryBytes"] and sha(unsigned) == value["binarySha256"], "artifact")
    prefix = macho(unsigned, 16777228, 0)
    custody.stable()
    return prefix


def run(argv):
    require(len(argv) in (2, 4) and argv[0] == "--input" and
            (len(argv) == 2 or argv[2:] == ["--install", "--confirm-pristine-data-bootstrap"]), "schema")
    input_path = Path(argv[1])
    initial = Custody(os.getuid())
    try:
        info = os.lstat(input_path)
        require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600, "custody")
        input = public_input(read(initial.hold(input_path, maximum=16384), 16384))
    finally:
        initial.close()
    result = {"kind": "aglit-customer-mac-offline-bootstrap-v2", "state": "plan-only", "toolingSourceCommit": input["toolingSourceCommit"],
              "normalBootPerformed": False, "nativeSecurityVerified": False, "firstGuiLoginVerified": False,
              "postLoginVolumeOwnershipVerified": False, "coldCloneProven": False, "runtimeReady": False,
              "modelAccountsCopied": False, "distributionEligible": False}
    if len(argv) == 2:
        validate_output(result, "plan")
        return result
    require(platform.system() == "Darwin" and platform.machine() == "arm64" and os.getuid() == os.geteuid() == 0, "platform")
    factory = Path(input["factoryDirectory"])
    owner = os.lstat(factory).st_uid
    require(factory.name.startswith("customer-mac-factory-"), "custody")
    factory_id = factory.name[len("customer-mac-factory-"):]
    require(owner >= 501 and stat.S_IMODE(os.lstat(factory).st_mode) == 0o700 and
            str(uuid.UUID(factory_id)) == factory_id and uuid.UUID(factory_id).version == 4 and
            factory.parent == Path(pwd.getpwuid(owner).pw_dir) / ".aglit-ai/pipelines/artifacts", "custody")
    custody = Custody(owner)
    whole = mounted = media = None
    output = None
    try:
        custody.hold(factory, directory=True)
        parent = custody.hold(factory.parent, directory=True)
        require(os.fstat(parent).st_uid == owner and stat.S_IMODE(os.fstat(parent).st_mode) == 0o700, "custody")
        queues(custody, owner)
        os.setpriority(os.PRIO_PROCESS, 0, 19)
        require(os.getpriority(os.PRIO_PROCESS, 0) == 19, "queue")
        for name in SOURCE_FILES:
            custody.hold(HERE / name, maximum=1024 * 1024)
        require(command(["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "safe.directory=" + str(REPO), "rev-parse", "HEAD"]).strip().decode() == input["toolingSourceCommit"] and
                not command(["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "safe.directory=" + str(REPO), "status", "--porcelain", "--untracked-files=normal"]).strip(), "source")
        source = {name: sha(read(custody.hold(HERE / name), 1024 * 1024)) for name in SOURCE_FILES}
        birth_fd = custody.hold(factory / "factory-birth.json", maximum=65536)
        preparation_fd = custody.hold(factory / "factory-preparation.json", maximum=65536)
        require(all(os.fstat(fd).st_uid == owner and stat.S_IMODE(os.fstat(fd).st_mode) == 0o600
                    for fd in (birth_fd, preparation_fd)), "custody")
        birth = read(birth_fd, 65536)
        preparation = read(preparation_fd, 65536)
        require(sha(birth) == input["factoryBirthSha256"] and sha(preparation) == input["factoryPreparationSha256"], "source")
        birth, preparation = object_json(birth), object_json(preparation)
        preparation_artifacts(custody, factory, input, birth, preparation)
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
        require(digest(config_fd) == input["configurationSha256"] and digest(disk_fd) == input["diskSha256"] and
                digest(nvram_fd) == input["nvramSha256"], "source")
        configuration = object_json(read(config_fd, 65536))
        require(configuration.get("os") == "darwin" and configuration.get("arch") == "arm64" and
                configuration.get("diskFormat", "raw") == "raw" and
                re.fullmatch(r"[0-9a-f]{2}(:[0-9a-f]{2}){5}", configuration.get("macAddress", "")) and
                int(configuration["macAddress"][:2], 16) & 3 == 2, "source")
        identifier = base64.b64decode(configuration.get("ecid", ""), validate=True)
        require(0 < len(identifier) <= 1024, "source")
        tart = Path(input["tartApplication"]) / "Contents/MacOS/tart"
        require(digest(custody.hold(tart)) == input["tartExecutableSha256"] == preparation.get("tartExecutableSha256"), "artifact")
        command(["/usr/bin/codesign", "--verify", "--deep", "--strict", "-R", TART, input["tartApplication"]])
        require(re.search(rb"(?:^|\s)2\.32\.1(?:\s|$)", command([str(tart), "--version"])), "artifact")
        worker_prefix = compiled_worker(custody, input)
        binaries = {}
        for key, name, architectures in (("worker", "customer-guest-enrollment", ("arm64",)), ("guestAgent", "tart-guest-agent", ("arm64", "x86_64"))):
            file = Path(input[key + "Binary"])
            data = read(custody.hold(file), 128 * 1024 ** 2)
            require(sha(data) == input[key + "Sha256"], "artifact")
            if key == "worker":
                macho(data, 16777228, 0, worker_prefix)
            else:
                signed_vendor(data)
            signed(file, architectures)
            binaries[name] = data
        boot = daemon("ai.aglit.customer-bootstrap", ["/usr/local/libexec/aglit-customer/tart-guest-agent", "--run-rpc",
                       "--exec-wrapper=/usr/local/libexec/aglit-customer/customer-guest-enrollment", "--exec-wrapper=--rpc-gate"])
        ssh = daemon("ai.aglit.customer-ssh", ["/usr/sbin/sshd", "-D", "-e", "-f", "/private/etc/ssh/aglit_customer_sshd_config"], ssh=True)
        recipe = sha(json.dumps({"source": source, "vendor": VENDOR_COMMIT, "vendorCode": VENDOR_CODE,
                                "boot": sha(boot), "sshService": sha(ssh), "sshPolicy": sha(SSH_POLICY)}, sort_keys=True).encode())
        manifest = {"kind": "aglit-customer-mac-pristine-factory-v2", "setupMode": "pristine-first-boot", "factoryId": factory_id,
                    "factoryMac": configuration["macAddress"], "factoryVZIdentifierSha256": sha(identifier),
                    "factoryConfigurationSha256": input["configurationSha256"], "workerSourceCommit": input["workerSourceCommit"],
                    "workerSha256": input["workerSha256"], "workerSchemaSha256": source[WORKER_SCHEMA.name],
                    "guestAgentSourceCommit": VENDOR_COMMIT, "guestAgentSha256": input["guestAgentSha256"],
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
        custody.allow_disk_mutation(disk)
        attachment = plistlib.loads(command(["/usr/bin/hdiutil", "attach", "-nomount", "-readwrite", "-owners", "on", "-imagekey", "diskimage-class=CRawDiskImage", "-plist", str(disk)]))
        # Capture the owned whole device before any later volume admission fails.
        whole = attached_whole(attachment)
        media = media_identity(whole)
        whole, data, volume_group = owned_volumes(attachment)
        device = volume_id(data["DeviceIdentifier"])
        command(["/usr/sbin/diskutil", "mount", "nobrowse", "-mountOptions", "owners", "-mountPoint", str(mount), device])
        mounted = mount
        require(os.path.ismount(mount), "volume")
        info = plistlib.loads(command(["/usr/sbin/diskutil", "info", "-plist", device]))
        owned_data_mount(info, mount, device, data)
        custody.hold(mount, directory=True)
        pristine_data(custody, mount, device)
        public_files = {"usr/local/libexec/aglit-customer/" + name: (data, 0o755) for name, data in binaries.items()}
        public_files.update({"usr/local/libexec/aglit-customer/" + WORKER_SCHEMA.name: (read(custody.hold(WORKER_SCHEMA), 1024 * 1024), 0o644),
                             "Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist": (boot, 0o644),
                             "Library/LaunchDaemons/ai.aglit.customer-ssh.plist": (ssh, 0o644),
                             "private/var/db/aglit-customer-factory/manifest.json": (json.dumps(manifest, separators=(",", ":")).encode() + b"\n", 0o600)})
        # New fixed policy path avoids replacing any preexisting Apple file.
        public_files["private/etc/ssh/aglit_customer_sshd_config"] = (SSH_POLICY, 0o644)
        for relative, (data, mode) in public_files.items():
            write_data(custody, mount, relative, data, mode)
        custody.stable()
        custody.release_below(mount)
        require(media_identity(whole, cleanup=True) == media, "cleanup")
        command(["/usr/sbin/diskutil", "unmount", device], cleanup=True)
        mounted = None
        require(media_identity(whole, cleanup=True) == media, "cleanup")
        command(["/usr/bin/hdiutil", "detach", whole], cleanup=True)
        whole = None
        custody.stable()
        result.update(state="installed-offline", factoryId=factory_id, vmName=vm, beforeDiskSha256=input["diskSha256"],
                      afterDiskSha256=digest(disk_fd), configurationSha256=input["configurationSha256"], nvramSha256=input["nvramSha256"],
                      factoryVZIdentifierSha256=sha(identifier), dataVolumeUUID=guid(info["VolumeUUID"]), volumeGroupUUID=volume_group,
                      factoryRecipeSha256=recipe, files={name: sha(data) for name, (data, _) in public_files.items()},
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
                require(whole is not None and media is not None and media_identity(whole, cleanup=True) == media, "cleanup")
                command(["/usr/sbin/diskutil", "unmount", str(mounted)], cleanup=True)
                mounted = None
            except Exception:
                pass
        if whole is not None:
            try:
                require(media is not None and media_identity(whole, cleanup=True) == media, "cleanup")
                command(["/usr/bin/hdiutil", "detach", whole], cleanup=True)
                whole = None
            except Exception:
                pass
        custody.close()
        # Interrupted/failed output and exact disk are deliberately preserved.
        # If native attach returned no parseable device, cleanup is unknown and
        # no image or runtime admission exists; the owner must recover it in place.


def abort(signum, frame):
    global ABORTED
    ABORTED = True


if __name__ == "__main__":
    for item in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(item, abort)
    os.umask(0o077)
    try:
        value = run(sys.argv[1:])
        print(json.dumps(value, sort_keys=True))
    except Exception as error:
        categories = {"guard", "schema", "custody", "platform", "queue", "source", "artifact", "compiler",
                      "attach", "volume", "pristine", "crypto", "write", "cleanup", "deadline", "supervision",
                      "native-exit", "output-limit", "output"}
        category = str(error) if type(error) is RuntimeError and str(error) in categories else "internal"
        print(json.dumps({"kind": "aglit-customer-mac-offline-bootstrap-failure-v2", "status": "rejected",
                          "installed": False, "distributionEligible": False, "requiresOwnedRecovery": True,
                          "category": category}))
        sys.exit(2)
