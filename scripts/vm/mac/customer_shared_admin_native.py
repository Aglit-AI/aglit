"""Shared-admin-v1 source and publisher admission; no operation runs on import."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SCHEMA = HERE / "customer-shared-admin-native.schema.json"
GUARD_SOURCE = HERE / "install-customer-factory-offline.py"
GUARD_SHA256 = "da272e9bfe7bbf3f14cf424c6cf8aa220079aab06f1fafe709e7b3a51c138998"
POLICY = "shared-admin-v1"
IDENTIFIER = "ai.aglit.customer.shared-admin-native-v1"
IDENTITY = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"
BUNDLE_NAME = "AglitSharedAdminNative.bundle"
MANIFEST = "compilation-receipt.json"
STANDALONE_WORKER = "Standalone/customer-guest-enrollment"
STANDALONE_RECEIPT = "standalone-worker-receipt.json"
AGENT_SHA256 = "8bbbffe09d207164cbabc06a2b2f5085e041290e75247d28db0a0e1fa852646e"
SOURCES = {
    "scripts/vm/mac/customer-guest-pristine-enrollment-v3-native.swift": "5ce05c9af3a29e38dafadc68b1e91c6b589a3f1c8add4b7d1b2dca35a4fe560f",
    "scripts/vm/mac/customer-guest-pristine-enrollment-v3.swift": "c6db9f4f57b97b559e6d054be9c2db1de918cd072b17706496987f1767d6b828",
    "scripts/vm/mac/customer-guest-pristine-enrollment-v3.schema.json": "8578fd0d56541feff27943581080180c4032e69f603ac10f307588e9ea4f1f4f",
    "packages/desktop-app/electron/customer-mac-guest-desktop-observer-v3.swift": "09e9eaf58e9ffc2473c324dfd29be57c415c58d8b969b7adeda8425ff10b713f",
    "packages/desktop-app/electron/customer-mac-vnc-client-v3.swift": "f2219e30e79ed55a670782ee9f080b4b4c41ad4e2a93a5d57e886cea8c1bdc71",
    "packages/host-app/electron/customer-mac-desktop-continuation-v3.schema.json": "4abe7eaa7428bc81c02ac9833a3c2971ef6c113c4b8cdf3a23cd88d929169a30",
}
HELPER_SOURCES = {
    "customer-guest-enrollment": list(SOURCES)[:2],
    "customer-guest-desktop-observer": ["packages/desktop-app/electron/customer-mac-guest-desktop-observer-v3.swift"],
    "customer-mac-vnc-client": ["packages/desktop-app/electron/customer-mac-vnc-client-v3.swift"],
}
QUEUE_KEYS = ("AGLIT_DEPLOY_WORK_DIR", "AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID", "AGLIT_HEAVY_DEPLOY_LOCK_ROOT", "AGLIT_LOW_RESOURCE_LOCK_ROOT",
              "AGLIT_LOW_RESOURCE_ACTIVE", "AGLIT_LOW_RESOURCE_LEASE_HELD", "AGLIT_LOW_RESOURCE_SERIALIZE",
              "AGLIT_LOW_RESOURCE_NICE", "TMPDIR")


def require(value, category="guard"):
    if not value:
        raise RuntimeError(category)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def parse(data):
    require(len(data) <= 65536, "schema")
    def pairs(items):
        out = {}
        for key, value in items:
            require(key not in out, "schema")
            out[key] = value
        return out
    return json.loads(data, object_pairs_hook=pairs)


def validate(value, rule, depth=0):
    require(depth <= 8, "schema")
    if "const" in rule:
        require(type(value) is type(rule["const"]) and value == rule["const"], "schema")
    kind = rule.get("type")
    if kind == "object":
        require(type(value) is dict and set(value) == set(rule["required"]), "schema")
        for key, child in rule["properties"].items():
            validate(value[key], child, depth + 1)
    elif kind == "string":
        require(type(value) is str and re.fullmatch(rule["pattern"], value) is not None, "schema")
    elif kind == "integer":
        require(type(value) is int and rule["minimum"] <= value <= rule["maximum"], "schema")
    else:
        require("const" in rule, "schema")


def public_bytes(file, maximum=1048576):
    file = Path(file)
    require(file.is_absolute() and str(file) == os.path.normpath(str(file)), "custody")
    stamp = lambda s, directory: ((s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode) if directory else
        (s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns))
    held = []
    try:
        for current in [Path("/"), *reversed(file.parents), file]:
            if any(name == current for name, _, _, _ in held):
                continue
            directory = current != file
            named = os.lstat(current)
            sticky = str(current) == "/private/tmp" and named.st_uid == 0 and named.st_mode & stat.S_ISVTX
            require(not stat.S_ISLNK(named.st_mode) and os.path.realpath(current) == str(current) and
                    named.st_uid in (0, 501, os.getuid()) and (not named.st_mode & 0o022 or sticky) and
                    (stat.S_ISDIR(named.st_mode) if directory else stat.S_ISREG(named.st_mode) and
                     named.st_nlink == 1 and 0 < named.st_size <= maximum), "custody")
            fd = os.open(current, os.O_RDONLY | os.O_NOFOLLOW | (os.O_DIRECTORY if directory else os.O_NONBLOCK))
            held.append((current, fd, stamp(named, directory), directory))
            require(stamp(os.fstat(fd), directory) == stamp(named, directory), "custody")
        data = bytearray()
        while len(data) <= maximum:
            chunk = os.read(fd, min(65536, maximum + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
        require(len(data) == os.fstat(fd).st_size, "custody")
        for name, descriptor, before, directory in held:
            require(stamp(os.fstat(descriptor), directory) == before and stamp(os.lstat(name), directory) == before and
                    os.path.realpath(name) == str(name), "custody")
        return bytes(data)
    finally:
        for _, fd, _, _ in held:
            os.close(fd)


def guards(seconds=900):
    # Reuse fixed reviewed custody/queue/native/disk guards, never the legacy
    # install dispatcher. No caller-supplied module, code or schema is loaded.
    data = public_bytes(GUARD_SOURCE)
    require(sha(data) == GUARD_SHA256, "source")
    marker = '\nif __name__ == "__main__":'
    text = data.decode("utf-8")
    require(text.count(marker) == 1, "source")
    ns = {"__name__": "shared_admin_reviewed_native_guards", "__file__": str(GUARD_SOURCE)}
    exec(compile(text[:text.index(marker)], str(GUARD_SOURCE), "exec"), ns)
    ns["DEADLINE"] = time.monotonic() + seconds
    ns["ENV"] = {**ns["ENV"], **{key: os.environ[key] for key in QUEUE_KEYS if key in os.environ}}
    return ns


def new_file(path, data, mode):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        view = memoryview(data)
        while view:
            count = os.write(fd, view)
            require(count > 0, "write")
            view = view[count:]
        os.fsync(fd)
    finally:
        os.close(fd)


def native_signature(ctx, path, architectures, bundle=False):
    requirement = ctx["AGLIT"] + (' and identifier "' + IDENTIFIER + '"' if bundle else '')
    ctx["command"](["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", *( ["--deep"] if bundle else []), "-R", requirement, str(path)])
    for arch in architectures:
        output = ctx["command"](["/usr/bin/codesign", "--display", "--verbose=4", "--arch", arch, str(path)], merge_stderr=True)
        rows = [line for line in output.splitlines() if line.startswith(b"CodeDirectory ")]
        flags = re.search(rb"\bflags=0x([0-9a-f]{1,8})(?:\(|\s|$)", rows[0]) if len(rows) == 1 else None
        require(flags and len(re.findall(rb"\bflags=", rows[0])) == 1 and int(flags[1], 16) & 0x10000 and
                [line for line in output.splitlines() if line.startswith(b"TeamIdentifier=")] == [b"TeamIdentifier=8DVJD3J343"] and
                re.search(rb"^Timestamp=(?!none$|not set$|missing$|invalid$).{1,256}$", output, re.M | re.I) is not None, "signature")


def standalone_worker_signature(ctx, path):
    """The distributed flat worker must not depend on a surrounding bundle."""
    native_signature(ctx, path, ("arm64",))
    details = ctx["command"](["/usr/bin/codesign", "--display", "--verbose=4", "--arch", "arm64", str(path)], merge_stderr=True)
    require(re.findall(rb"^Info\.plist=.*$", details, re.M) == [b"Info.plist=not bound"] and
            re.findall(rb"^Sealed Resources=.*$", details, re.M) == [b"Sealed Resources=none"], "standalone-signature")
    entitlements = ctx["command"](["/usr/bin/codesign", "--display", "--entitlements", ":-", "--arch", "arm64", str(path)])
    require(not entitlements or plistlib.loads(entitlements) == {}, "signature")


def sign_standalone_worker(ctx, custody, job, unsigned, compiled):
    """Sign a NEW copy, outside every bundle, then verify its exact flat layout.

    This never executes the worker or mutates a retained binary. The canonical
    producer supplies its held, observed compiler output and fixed code prefix.
    """
    require(sha(unsigned) == compiled["binarySha256"] and len(unsigned) == compiled["binaryBytes"], "compiler")
    ctx["macho"](unsigned, 16777228, 0, compiled["codePrefixSha256"])
    staging = job / "standalone-signing"
    os.mkdir(staging, 0o700)
    custody.hold(staging, directory=True)
    file = staging / "customer-guest-enrollment"
    new_file(file, unsigned, 0o755)
    custody.stable()
    ctx["command"](["/usr/bin/codesign", "--force", "--sign", IDENTITY, "--options", "runtime", "--timestamp", str(file)], seconds=120)
    standalone_worker_signature(ctx, file)
    signed = ctx["read"](custody.hold(file, maximum=1048576), 1048576)
    ctx["macho"](signed, 16777228, 0, compiled["codePrefixSha256"])
    # Relative to a new private admission root, this is the exact installed
    # guest layout. No Info.plist, CodeResources, bundle ancestor or symlink.
    relocation = job / "standalone-relocation"
    current = relocation
    for part in (None, "usr", "local", "libexec", "aglit-customer"):
        if part is not None:
            current = current / part
        os.mkdir(current, 0o700)
        custody.hold(current, directory=True)
    relocated = current / "customer-guest-enrollment"
    new_file(relocated, signed, 0o755)
    require(ctx["read"](custody.hold(relocated, maximum=1048576), 1048576) == signed, "custody")
    standalone_worker_signature(ctx, relocated)
    custody.stable()
    return signed


def source_closure(ctx, custody, source_commit, extra):
    git = ["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "safe.directory=" + str(REPO)]
    require(ctx["command"](git + ["rev-parse", "HEAD"]).strip().decode() == source_commit and
            not ctx["command"](git + ["status", "--porcelain", "--untracked-files=normal"]).strip(), "source")
    names = [*SOURCES, "scripts/vm/mac/customer_shared_admin_native.py", "scripts/vm/mac/customer-shared-admin-native.schema.json", *extra]
    for name in names:
        actual = ctx["read"](custody.hold(REPO / name, maximum=1048576), 1048576)
        recorded = ctx["command"](git + ["cat-file", "blob", source_commit + ":" + name])
        require(actual == recorded and (name not in SOURCES or sha(actual) == SOURCES[name]), "source")
    custody.stable()


def admit_bundle(ctx, custody, bundle, manifest_sha256, source_commit):
    bundle = Path(bundle)
    require(bundle.name == BUNDLE_NAME, "artifact")
    directories = {"": {"Contents"}, "Contents": {"Info.plist", "MacOS", "Helpers", "Resources", "_CodeSignature"},
                   "Contents/MacOS": {"customer-guest-enrollment"},
                   "Contents/Helpers": {"tart-guest-agent", "customer-guest-desktop-observer", "customer-mac-vnc-client"},
                   "Contents/Resources": {MANIFEST, STANDALONE_RECEIPT, "Standalone", "customer-guest-pristine-enrollment-v3.schema.json", "customer-mac-desktop-continuation-v3.schema.json"},
                   "Contents/Resources/Standalone": {"customer-guest-enrollment"},
                   "Contents/_CodeSignature": {"CodeResources"}}
    for relative, names in directories.items():
        directory = bundle / relative
        fd = custody.hold(directory, directory=True)
        require(os.fstat(fd).st_uid == custody.owner and set(os.listdir(directory)) == names, "custody")
    def held(relative, maximum=1048576):
        return ctx["read"](custody.hold(bundle / relative, maximum=maximum), maximum)
    raw = held("Contents/Resources/" + MANIFEST, 65536)
    require(sha(raw) == manifest_sha256, "source")
    value = parse(raw)
    validate(value, parse(public_bytes(SCHEMA))["$defs"]["compilation"])
    require(value["sourceCommit"] == source_commit and value["sourceHashes"] == SOURCES, "source")
    info = plistlib.loads(held("Contents/Info.plist", 16384))
    require(info == {"CFBundleIdentifier": IDENTIFIER, "CFBundleExecutable": "customer-guest-enrollment",
                     "CFBundlePackageType": "BNDL", "CFBundleVersion": "1", "CFBundleShortVersionString": "1.0.0",
                     "AglitSourceCommit": source_commit, "AglitCredentialPolicy": POLICY}, "artifact")
    held("Contents/_CodeSignature/CodeResources")
    native_signature(ctx, bundle, ("arm64",), bundle=True)
    binaries = {}
    for name in [*HELPER_SOURCES, "tart-guest-agent"]:
        relative = "Contents/" + ("MacOS/" if name == "customer-guest-enrollment" else "Helpers/") + name
        path = bundle / relative
        data = held(relative, 128 * 1024 * 1024)
        if name == "tart-guest-agent":
            ctx["signed_vendor"](data)
            native_signature(ctx, path, ("arm64", "x86_64"))
        else:
            ctx["macho"](data, 16777228, 0, value["outputs"][name]["codePrefixSha256"])
            native_signature(ctx, path, ("arm64",))
        binaries[name] = data
    # The bundle main executable seals its Info.plist/resources and must never
    # be extracted as flat executable bytes. Admit only the independent signed
    # worker sealed as a resource alongside the original compilation receipt.
    standalone_raw = held("Contents/Resources/" + STANDALONE_RECEIPT, 65536)
    standalone = parse(standalone_raw)
    validate(standalone, parse(public_bytes(SCHEMA))["$defs"]["standaloneWorker"])
    compiled = value["outputs"]["customer-guest-enrollment"]
    require(standalone["compilationManifestSha256"] == sha(raw) and
            standalone["unsignedBinarySha256"] == compiled["binarySha256"] and
            standalone["codePrefixSha256"] == compiled["codePrefixSha256"], "source")
    worker_path = bundle / "Contents/Resources" / STANDALONE_WORKER
    worker = held("Contents/Resources/" + STANDALONE_WORKER)
    require(sha(worker) == standalone["signedBinarySha256"], "artifact")
    ctx["macho"](worker, 16777228, 0, compiled["codePrefixSha256"])
    standalone_worker_signature(ctx, worker_path)
    binaries["customer-guest-enrollment"] = worker
    for name in ["customer-guest-pristine-enrollment-v3.schema.json", "customer-mac-desktop-continuation-v3.schema.json"]:
        source = next(key for key in SOURCES if Path(key).name == name)
        require(sha(held("Contents/Resources/" + name)) == SOURCES[source], "source")
    custody.stable()
    return value, binaries
