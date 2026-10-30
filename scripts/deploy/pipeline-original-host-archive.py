#!/usr/bin/env python3
"""Fixed-namespace original-host archive transport; never removes a producer output."""
import fcntl
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
import struct
import uuid
import select
import errno

MAX_PAYLOAD = 64 * 1024**3
MAX_POOL = 256 * 1024**3
MAX_ENTRIES = 4096
RESERVE = 10_000_000_000
CONTROL_ALLOWANCE = 16 * 1024**2
SHA = re.compile(r"[a-f0-9]{64}")
UUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
DEADLINE = time.monotonic() + 30 * 60


def need(value, reason):
    if not value:
        raise RuntimeError(reason)


def bound():
    need(time.monotonic() < DEADLINE, "original archive copy deadline")


def input_piece(maximum):
    # The first request is the only buffered line. Payload starts only after the
    # ready frame, so an owned stalled sender cannot hold the archive lock forever.
    bound()
    need(select.select([sys.stdin.buffer], [], [], max(0, DEADLINE - time.monotonic()))[0],
         "original archive sender deadline")
    return sys.stdin.buffer.read1(maximum)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def unique(items):
    result = {}
    for key, value in items:
        need(key not in result, "duplicate archive input")
        result[key] = value
    return result


def directory(path, create=False):
    if create:
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            pass
    value = path.lstat()
    need(stat.S_ISDIR(value.st_mode) and not path.is_symlink() and path.resolve() == path
         and value.st_uid == os.getuid() and not value.st_mode & 0o077,
         "private original archive directory required")
    return value


def regular(path, maximum, links=1):
    value = path.lstat()
    need(stat.S_ISREG(value.st_mode) and not path.is_symlink() and path.resolve() == path
         and value.st_uid == os.getuid() and value.st_nlink == links
         and not value.st_mode & 0o077 and 0 <= value.st_size <= maximum,
         "private archive file required")
    return value


def stamp(value):
    return (value.st_dev, value.st_ino, value.st_mode, value.st_uid, value.st_gid,
            value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns, value.st_flags)


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_new(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb", closefd=False) as output:
            output.write(value)
            output.flush()
            os.fsync(fd)
    finally:
        os.close(fd)
    sync_directory(path.parent)


def read_control(path, maximum=65536):
    before = regular(path, maximum)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        raw = bytearray()
        while len(raw) <= maximum:
            piece = os.read(fd, min(1024**2, maximum + 1 - len(raw)))
            if not piece:
                break
            raw.extend(piece)
        need(len(raw) == before.st_size and stamp(os.fstat(fd)) == stamp(before)
             and stamp(path.lstat()) == stamp(before), "archive control changed")
        return bytes(raw)
    finally:
        os.close(fd)


def digest_file(path, expected_bytes, expected_sha, output=None):
    before = regular(path, MAX_PAYLOAD)
    need(before.st_size == expected_bytes, "archive length changed")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        need(stamp(os.fstat(fd)) == stamp(before), "archive inode changed")
        result = hashlib.sha256()
        count = 0
        while True:
            bound()
            piece = os.read(fd, 1024**2)
            if not piece:
                break
            count += len(piece)
            result.update(piece)
            if output is not None:
                output.write(piece)
        need(count == expected_bytes and result.hexdigest() == expected_sha
             and stamp(os.fstat(fd)) == stamp(before) and stamp(path.lstat()) == stamp(before),
             "archive bytes changed")
    finally:
        os.close(fd)


def partial_prefix(fd, path, maximum, links=1):
    before = regular(path, maximum, links)
    need(stamp(os.fstat(fd)) == stamp(before), "original copy staging inode changed")
    result = hashlib.sha256()
    count = 0
    os.lseek(fd, 0, os.SEEK_SET)
    while True:
        bound()
        piece = os.read(fd, 1024**2)
        if not piece:
            break
        count += len(piece)
        need(count <= maximum, "original copy staging exceeds payload")
        result.update(piece)
    need(count == before.st_size and stamp(os.fstat(fd)) == stamp(before)
         and stamp(path.lstat()) == stamp(before), "original copy staging changed during readback")
    return count, result, stamp(before)


def reconcile_copy_alias(partial, target, operation, manifest):
    # This only closes an interrupted exclusive publication of our derivative
    # copy. Exactly two names, same native inode and full digest are required.
    fd = os.open(partial, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        length, digest, before = partial_prefix(fd, partial, manifest["payloadBytes"], 2)
        need(length == manifest["payloadBytes"] and digest.hexdigest() == manifest["payloadSha256"]
             and before == stamp(target.lstat()), "unconfirmed archive publication preserved")
        partial.unlink()
        need(os.fstat(fd).st_nlink == 1 and stamp(os.fstat(fd)) == stamp(target.lstat()),
             "reconciled archive inode changed")
        sync_directory(operation)
    finally:
        os.close(fd)


def usage(root):
    pending = [root]
    count = total = 0
    deadline = time.monotonic() + 20
    while pending:
        need(time.monotonic() < deadline, "archive inventory deadline")
        entry = pending.pop()
        count += 1
        need(count <= MAX_ENTRIES, "archive inventory bound")
        value = entry.lstat()
        need(value.st_uid == os.getuid() and not value.st_mode & 0o077
             and not entry.is_symlink(), "unknown archive entry preserved")
        if stat.S_ISDIR(value.st_mode):
            pending.extend(entry.iterdir())
        else:
            need(stat.S_ISREG(value.st_mode) and value.st_nlink == 1,
                 "unknown archive file preserved")
            total += value.st_size
        need(total <= MAX_POOL, "archive pool bound")
    return total


def frame(value):
    sys.stdout.buffer.write(encode(value))
    sys.stdout.buffer.flush()


def backing_disk_identity(disk):
    value = disk.lstat()
    need(stat.S_ISREG(value.st_mode) and value.st_uid == os.getuid()
         and disk.resolve() == disk, "original VM backing disk required")
    class Attrs(ctypes.Structure):
        _fields_ = [("count", ctypes.c_uint16), ("reserved", ctypes.c_uint16)] + [(name, ctypes.c_uint32) for name in ("common", "volume", "directory", "file", "fork")]
    fd = os.open(disk, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        # The running original VM legitimately changes disk contents and mtime.
        # This is an identity/volume anchor, never an archive of the VM image.
        identity = lambda entry: (entry.st_dev, entry.st_ino, entry.st_mode, entry.st_uid,
                                  entry.st_gid, entry.st_nlink, entry.st_size)
        need(identity(os.fstat(fd)) == identity(value), "original backing inode changed")
        attrs = Attrs(5, 0, 0x80000200, 0x80040000, 0, 0, 0)
        buffer = ctypes.create_string_buffer(64)
        libc = ctypes.CDLL(None, use_errno=True)
        need(libc.fgetattrlist(fd, ctypes.byref(attrs), buffer, 64, 0) == 0
             and struct.unpack_from("=I5I", buffer.raw) == (56, 0x80000200, 0x40000, 0, 0, 0),
             "exact native backing volume/birth required")
        seconds, nanoseconds = struct.unpack_from("=qq", buffer.raw, 24)
        need(0 <= nanoseconds < 1_000_000_000 and identity(os.fstat(fd)) == identity(value)
             and identity(disk.lstat()) == identity(value), "original backing identity changed")
        return {"volumeUuid": str(uuid.UUID(bytes=buffer.raw[40:56])), "inode": str(value.st_ino),
                "birthSeconds": str(seconds), "birthNanoseconds": str(nanoseconds), "bytes": str(value.st_size)}
    finally:
        os.close(fd)


def raw_metadata(fd):
    # Outer-container attributes are witnessed in full and separately from any
    # serialized original member metadata. No xattr or ACL is stripped/ignored.
    libc = ctypes.CDLL(None, use_errno=True)
    libc.flistxattr.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int]
    libc.flistxattr.restype = ctypes.c_ssize_t
    libc.fgetxattr.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int]
    libc.fgetxattr.restype = ctypes.c_ssize_t
    libc.acl_get_fd_np.argtypes = [ctypes.c_int, ctypes.c_int]
    libc.acl_get_fd_np.restype = ctypes.c_void_p
    libc.acl_to_text.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ssize_t)]
    libc.acl_to_text.restype = ctypes.c_void_p
    libc.acl_free.argtypes = [ctypes.c_void_p]
    libc.acl_free.restype = ctypes.c_int
    size = libc.flistxattr(fd, None, 0, 0)
    need(0 <= size <= 65536, "bounded outer-container metadata required")
    names = ctypes.create_string_buffer(size)
    need(libc.flistxattr(fd, names, size, 0) == size, "outer-container xattrs changed")
    rows, total = [], 0
    candidates = sorted(name for name in names.raw.split(b"\0") if name)
    need(len(candidates) <= 128 and len(set(candidates)) == len(candidates),
         "bounded unique outer-container xattrs required")
    for name in candidates:
        length = libc.fgetxattr(fd, name, None, 0, 0, 0)
        need(0 <= length <= 2 * 1024**2, "bounded outer-container xattr required")
        value = ctypes.create_string_buffer(length)
        need(libc.fgetxattr(fd, name, value, length, 0, 0) == length,
             "outer-container xattr changed")
        total += length
        need(total <= 4 * 1024**2, "outer-container metadata bound")
        rows.append([name.hex(), value.raw.hex()])
    ctypes.set_errno(0)
    acl = libc.acl_get_fd_np(fd, 0x100)
    need(acl or ctypes.get_errno() == errno.ENOENT, "outer-container ACL unavailable")
    acl_hex = None
    if acl:
        length, text = ctypes.c_ssize_t(), None
        try:
            text = libc.acl_to_text(acl, ctypes.byref(length))
            need(text and 0 <= length.value <= 65536, "bounded outer-container ACL required")
            acl_hex = ctypes.string_at(text, length.value).hex()
        finally:
            if text:
                libc.acl_free(text)
            libc.acl_free(acl)
    return {"xattrs": rows, "aclTextHex": acl_hex}


def container_custody(target, manifest):
    before = regular(target, manifest["payloadBytes"])
    need(before.st_size == manifest["payloadBytes"], "outer-container length changed")
    fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        native = backing_disk_identity(target)
        attrs = raw_metadata(fd)
        need(stamp(os.fstat(fd)) == stamp(before), "outer-container inode changed")
        digest = hashlib.sha256()
        for piece in iter(lambda: os.read(fd, 1024**2), b""):
            bound()
            digest.update(piece)
        need(digest.hexdigest() == manifest["payloadSha256"]
             and stamp(os.fstat(fd)) == stamp(before) == stamp(target.lstat())
             and native == backing_disk_identity(target) and attrs == raw_metadata(fd),
             "outer-container native custody changed")
        return {"kind": "aglit-original-host-container-custody-v1", "version": 1,
                "archivePath": str(target), "payloadSha256": manifest["payloadSha256"],
                "payloadBytes": manifest["payloadBytes"], "native": native,
                "stat": {key: str(getattr(before, key)) for key in
                         ("st_ino", "st_mode", "st_uid", "st_gid", "st_nlink", "st_size", "st_mtime_ns", "st_ctime_ns", "st_flags")},
                "rawMetadata": attrs, "originalMemberMetadataAsserted": False,
                "sourceRetirementAuthorized": False}
    finally:
        os.close(fd)


def main():
    need(len(sys.argv) == 4 and sys.platform == "darwin" and os.getuid() == 501,
         "original physical Mac archive context required")
    expected_device, expected_host, expected_vm = sys.argv[1:]
    raw = sys.stdin.buffer.readline(65537)
    need(0 < len(raw) <= 65536 and raw.endswith(b"\n"), "bounded archive request required")
    request = json.loads(raw, object_pairs_hook=unique)
    need(set(request) == {"kind", "version", "action", "deviceId", "physicalHost", "vmName", "manifest", "manifestSha256"}
         and request["kind"] == "aglit-pipeline-original-host-cold-archive-v1"
         and type(request["version"]) is int and request["version"] == 1
         and request["action"] in ("put", "verify", "get")
         and request["deviceId"] == expected_device and re.fullmatch(r"[a-f0-9]{16}", expected_device)
         and request["physicalHost"] == expected_host
         and request["vmName"] == expected_vm and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", expected_vm),
         "exact original archive transport binding required")
    manifest = request["manifest"]
    need(type(manifest) is dict and set(manifest) == {"kind", "version", "packageName", "platform", "source", "operationId", "payloadSha256", "payloadBytes", "restorePath", "producerProofSha256", "treeManifestSha256"}, "closed archive manifest required")
    need(manifest["kind"] == "aglit-pipeline-cold-payload-v1"
         and type(manifest["version"]) is int and manifest["version"] == 1
         and manifest["packageName"] in ("desktop-app", "host-app", "mobile-app", "public-api", "web-app", "model-proxy-service")
         and manifest["platform"] in ("darwin", "win32", "linux")
         and isinstance(manifest["source"], str) and re.fullmatch(r"[a-f0-9]{40}", manifest["source"])
         and isinstance(manifest["operationId"], str) and UUID.fullmatch(manifest["operationId"])
         and all(isinstance(manifest[key], str) and SHA.fullmatch(manifest[key]) for key in ("payloadSha256", "producerProofSha256", "treeManifestSha256"))
         and type(manifest["payloadBytes"]) is int and 0 < manifest["payloadBytes"] <= MAX_PAYLOAD
         and isinstance(manifest["restorePath"], str) and 0 < len(manifest["restorePath"]) <= 4096
         and not any(c in manifest["restorePath"] for c in "\0\r\n")
         and (manifest["restorePath"].startswith("/") or re.match(r"[A-Za-z]:\\", manifest["restorePath"]))
         and request["manifestSha256"] == hashlib.sha256(encode(manifest)).hexdigest(),
         "qualified archive manifest required")
    home = Path.home()
    disk = home / ".tart" / "vms" / expected_vm / "disk.img"
    disk_identity = backing_disk_identity(disk)
    root = home / ".aglit-ai"
    directory(root)
    root = root / "pipeline-cold-artifacts"
    creating = request["action"] == "put"
    directory(root, creating)
    need(root.stat().st_dev == disk.stat().st_dev, "archive and original backing disk volume differ")
    device_root = root / expected_device
    directory(device_root, creating)
    lock = root / ".archive-lock"
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        need(stamp(os.fstat(fd)) == stamp(regular(lock, 0)), "archive lock changed")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        objects, operations = device_root / "objects", device_root / "operations"
        directory(objects, creating)
        directory(operations, creating)
        target = objects / (manifest["payloadSha256"] + ".payload")
        operation = operations / manifest["operationId"]
        intent = encode({"kind": "aglit-original-host-archive-intent-v1", "version": 1,
                         "deviceId": expected_device, "physicalHost": expected_host, "vmName": expected_vm,
                         "diskIdentity": disk_identity, "manifestSha256": request["manifestSha256"], "manifest": manifest})
        if operation.exists():
            directory(operation)
            need(read_control(operation / "intent.json") == intent, "existing archive intent preserved")
        else:
            need(creating, "original archive intent unavailable")
            total = usage(root)
            space = os.statvfs(device_root)
            need(total + manifest["payloadBytes"] + CONTROL_ALLOWANCE <= MAX_POOL
                 and space.f_bavail * space.f_frsize >= RESERVE + manifest["payloadBytes"] + CONTROL_ALLOWANCE,
                 "original host archive capacity unavailable")
            directory(operation, True)
            write_new(operation / "intent.json", intent)
        if (operation / "verified.json").exists():
            completed = read_control(operation / "verified.json")
            receipt = json.loads(completed, object_pairs_hook=unique)
            need(set(receipt) == {"kind", "version", "deviceId", "physicalHost", "vmName", "manifestSha256", "payloadSha256", "payloadBytes", "archivePath", "restorePath", "verifiedAt", "sourceRetirementAuthorized", "containerCustodySha256"}
                 and receipt["kind"] == "aglit-original-host-archive-verified-v1" and receipt["version"] == 1
                 and receipt["deviceId"] == expected_device and receipt["physicalHost"] == expected_host
                 and receipt["vmName"] == expected_vm and receipt["archivePath"] == str(target)
                 and receipt["restorePath"] == manifest["restorePath"]
                 and receipt["sourceRetirementAuthorized"] is False
                 and receipt["manifestSha256"] == request["manifestSha256"]
                 and receipt["payloadSha256"] == manifest["payloadSha256"]
                 and receipt["payloadBytes"] == manifest["payloadBytes"], "archive completion changed")
            container = read_control(operation / "container-custody.json", CONTROL_ALLOWANCE)
            need(receipt["containerCustodySha256"] == hashlib.sha256(container).hexdigest()
                 and container == encode(container_custody(target, manifest)),
                 "outer-container custody changed")
        else:
            need(creating, "original archive is not verified; original and partial stay preserved")
            # Resume only this exact original operation and exact manifest. A
            # completed host lock acquisition does not assert producer closure.
            # Unknown/changed partials are never reset, replaced or removed.
            partial = operation / "payload.partial"
            if target.exists() and partial.exists():
                reconcile_copy_alias(partial, target, operation, manifest)
            partial_bytes = regular(partial, manifest["payloadBytes"]).st_size if partial.exists() else 0
            total = usage(root)
            space = os.statvfs(device_root)
            need(total + manifest["payloadBytes"] - partial_bytes + CONTROL_ALLOWANCE <= MAX_POOL
                 and space.f_bavail * space.f_frsize >= RESERVE + manifest["payloadBytes"] - partial_bytes + CONTROL_ALLOWANCE,
                 "original host archive capacity unavailable")
            if not target.exists():
                if partial.exists():
                    payload_fd = os.open(partial, os.O_RDWR | os.O_NOFOLLOW)
                else:
                    payload_fd = os.open(partial, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                    sync_directory(operation)
                attempt = None
                try:
                    offset, result, expected_stamp = partial_prefix(payload_fd, partial, manifest["payloadBytes"])
                    attempts = operation / "copy-attempts"
                    directory(attempts, True)
                    attempt = attempts / str(uuid.uuid4())
                    directory(attempt, True)
                    write_new(attempt / "started.json", encode({
                        "kind": "aglit-original-host-copy-attempt-v1", "version": 1,
                        "state": "copying", "manifestSha256": request["manifestSha256"],
                        "offset": offset, "prefixSha256": result.hexdigest(),
                        "startedAt": int(time.time() * 1000), "sourceRetirementAuthorized": False}))
                    frame({"state": "ready", "manifestSha256": request["manifestSha256"],
                           "offset": offset, "prefixSha256": result.hexdigest()})
                    remaining = manifest["payloadBytes"] - offset
                    while remaining:
                        bound()
                        current_space = os.statvfs(device_root)
                        need(current_space.f_bavail * current_space.f_frsize >= RESERVE + min(1024**2, remaining) + CONTROL_ALLOWANCE,
                             "original archive reserve reached")
                        piece = input_piece(min(1024**2, remaining))
                        need(piece, "archive transfer interrupted")
                        need(stamp(os.fstat(payload_fd)) == expected_stamp
                             and stamp(partial.lstat()) == expected_stamp,
                             "original copy staging changed before append")
                        result.update(piece)
                        view = memoryview(piece)
                        while view:
                            written = os.write(payload_fd, view)
                            need(written > 0, "archive write interrupted")
                            view = view[written:]
                        expected_stamp = stamp(os.fstat(payload_fd))
                        need(stamp(partial.lstat()) == expected_stamp,
                             "original copy staging path changed during append")
                        remaining -= len(piece)
                    need(input_piece(1) == b"" and result.hexdigest() == manifest["payloadSha256"],
                         "archive transfer digest mismatch")
                    os.fsync(payload_fd)
                    length, final_digest, expected_stamp = partial_prefix(payload_fd, partial, manifest["payloadBytes"])
                    need(length == manifest["payloadBytes"] and final_digest.hexdigest() == manifest["payloadSha256"],
                         "full staged archive readback differs")
                    need(backing_disk_identity(disk) == disk_identity, "original backing disk changed")
                    # No replacement: keep the held, fully read-back staging FD
                    # across exclusive publication and verify both link names.
                    os.link(partial, target, follow_symlinks=False)
                    linked = os.fstat(payload_fd)
                    need(linked.st_nlink == 2 and stamp(linked) == stamp(partial.lstat())
                         == stamp(target.lstat()) and linked.st_ino == expected_stamp[1]
                         and linked.st_dev == expected_stamp[0], "published archive inode differs")
                    sync_directory(objects)
                    partial.unlink()
                    published = os.fstat(payload_fd)
                    need(published.st_nlink == 1 and stamp(published) == stamp(target.lstat()),
                         "published archive inode changed")
                    sync_directory(operation)
                    write_new(attempt / "completed.json", encode({
                        "kind": "aglit-original-host-copy-attempt-v1", "version": 1,
                        "state": "copied-and-read-back", "manifestSha256": request["manifestSha256"],
                        "completedAt": int(time.time() * 1000), "sourceRetirementAuthorized": False}))
                except Exception:
                    if attempt is not None:
                        write_new(attempt / "interrupted.json", encode({
                            "kind": "aglit-original-host-copy-attempt-v1", "version": 1,
                            "state": "interrupted-original-and-staging-preserved",
                            "manifestSha256": request["manifestSha256"],
                            "observedAt": int(time.time() * 1000), "sourceRetirementAuthorized": False}))
                    raise
                finally:
                    os.close(payload_fd)
            else:
                # A crash after exclusive publication can leave the object and
                # no receipt. Re-prove the exact object; never discard an
                # uncertain partial or claim an interrupted attempt completed.
                digest_file(target, manifest["payloadBytes"], manifest["payloadSha256"])
            need(backing_disk_identity(disk) == disk_identity,
                 "original backing disk changed")
            native_container = encode(container_custody(target, manifest))
            container_path = operation / "container-custody.json"
            if container_path.exists():
                need(read_control(container_path, CONTROL_ALLOWANCE) == native_container,
                     "existing outer-container custody preserved")
            else:
                write_new(container_path, native_container)
            receipt = {"kind": "aglit-original-host-archive-verified-v1", "version": 1,
                       "deviceId": expected_device, "physicalHost": expected_host, "vmName": expected_vm,
                       "manifestSha256": request["manifestSha256"], "payloadSha256": manifest["payloadSha256"],
                       "payloadBytes": manifest["payloadBytes"], "archivePath": str(target),
                       "restorePath": manifest["restorePath"], "verifiedAt": int(time.time() * 1000),
                       "containerCustodySha256": hashlib.sha256(native_container).hexdigest(),
                       "sourceRetirementAuthorized": False}
            write_new(operation / "verified.json", encode(receipt))
        need(backing_disk_identity(disk) == disk_identity,
             "original backing disk changed")
        frame({"state": "verified", "receipt": receipt})
        if request["action"] == "get":
            digest_file(target, manifest["payloadBytes"], manifest["payloadSha256"], sys.stdout.buffer)
            sys.stdout.buffer.flush()
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.stderr.write("Original-host archive preserved; transfer custody unavailable.\n")
        sys.exit(1)
