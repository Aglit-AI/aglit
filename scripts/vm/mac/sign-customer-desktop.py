#!/usr/bin/python3
"""Plan-default signing of one closed three-helper compiler profile."""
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
import sys
import subprocess
import time
import types

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SCHEMA = HERE / "customer-desktop-signing.schema.json"
SCHEMA_SHA = "afa08fa14d646b64c5050e1845e4456f019736b17bf3a03e6f159dd7931240c5"
SUPPORT = HERE / "sign-customer-bootstrap.py"
SUPPORT_SHA = "abf4f7853396adbc0cfa4e3a0785666a4ba8db18ff3c11fb972c86e4e93c0bf6"
PREREQUISITE_SHA = "34a89f331d1a4869107051f3919812f6700397636a76ed97807c64c04d4a11c5"
BOOTSTRAP_SCHEMA_SHA = "20ddb8c7c5c3bc6d01916e742ccc965d8b5cd2324aa103feb76d7ea6f540c640"
COMPILE_SOURCE = "8988763d8a4b19fa0839312d2d20f02bcc7eb341"
COMPILE_RECEIPT_SHA = "5447345dabd7cfe30779c2e9fe70213df8d1fcf80b9f1ee5c2ad77c75c2a9a27"
BUILD_ROOT = Path("/Users/admin/.aglit-ai/purgeable-artifacts")
READY_FALSE = {key: False for key in ("executed", "installed", "notarized", "factoryBooted",
    "firstGuiLoginVerified", "postLoginVolumeOwnershipVerified", "runtimeReady", "distributionEligible")}
support = contracts = custody = None
bindings = context = reused = None
active_profile = None
active_compile_source = COMPILE_SOURCE
active_receipt_sha = COMPILE_RECEIPT_SHA
active_receipt_bytes = 10227
stage, category = "input", "guard"
aborted = False


def need(value, reason="guard"):
    global category
    if not value:
        category = reason
        raise ValueError("guard")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def source_bytes(file, maximum=1024 * 1024):
    info = os.lstat(file)
    need(stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid()) and info.st_nlink == 1 and
         not info.st_mode & 0o022 and 0 < info.st_size <= maximum and os.path.realpath(file) == str(file), "source")
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        stamp = lambda row: (row.st_dev, row.st_ino, row.st_uid, row.st_gid, row.st_mode,
                            row.st_nlink, row.st_size, row.st_mtime_ns, row.st_ctime_ns)
        need(stamp(os.fstat(fd)) == stamp(info), "source")
        blocks, size = [], 0
        while size <= maximum:
            block = os.read(fd, min(1048576, maximum + 1 - size))
            if not block:
                break
            blocks.append(block)
            size += len(block)
        need(size == info.st_size and stamp(os.fstat(fd)) == stamp(info) == stamp(os.lstat(file)), "source")
        return b"".join(blocks)
    finally:
        os.close(fd)


def definitions(raw, file, name):
    text = raw.decode("utf-8")
    marker = '\nif __name__ == "__main__":'
    need(text.count(marker) == 1, "source")
    namespace = {"__name__": name, "__file__": str(file)}
    exec(compile(text[:text.index(marker)], str(file), "exec"), namespace)
    return namespace


def identical(left, right):
    if type(left) is not type(right):
        return False
    if type(left) is dict:
        return set(left) == set(right) and all(identical(left[key], right[key]) for key in left)
    if type(left) is list:
        return len(left) == len(right) and all(identical(a, b) for a, b in zip(left, right))
    return left == right


def validate(value, rule, depth=0):
    need(depth <= 12, "schema")
    if "anyOf" in rule:
        for choice in rule["anyOf"]:
            try:
                validate(value, choice, depth + 1)
                return
            except ValueError:
                pass
        need(False, "schema")
    if "$ref" in rule:
        need(set(rule) == {"$ref"} and rule["$ref"].startswith("#/$defs/"), "schema")
        name = rule["$ref"][len("#/$defs/"):]
        need(name in contracts["$defs"], "schema")
        return validate(value, contracts["$defs"][name], depth + 1)
    if "const" in rule:
        need(identical(value, rule["const"]), "schema")
    elif rule.get("type") == "object":
        need(type(value) is dict and set(value) == set(rule["required"]) == set(rule["properties"]) and
             rule.get("additionalProperties") is False, "schema")
        for key, child in rule["properties"].items():
            validate(value[key], child, depth + 1)
    elif rule.get("type") == "string":
        need(type(value) is str and re.fullmatch(rule["pattern"], value) is not None, "schema")
    elif rule.get("type") == "integer":
        need(type(value) is int and rule["minimum"] <= value <= rule["maximum"], "schema")
    else:
        need(False, "schema")


def fixed(rule):
    if "const" in rule:
        return rule["const"]
    need(rule.get("type") == "object" and rule.get("additionalProperties") is False and
         set(rule["properties"]) == set(rule["required"]), "source")
    return {key: fixed(child) for key, child in rule["properties"].items()}


def load_support():
    global support, contracts, bindings, context, reused
    raw = source_bytes(SUPPORT)
    need(sha(raw) == SUPPORT_SHA, "source")
    support = definitions(raw, SUPPORT, "reviewed_bootstrap_signing_definitions")
    raw_schema = source_bytes(SCHEMA, 65536)
    need(sha(raw_schema) == SCHEMA_SHA, "source")
    contracts = support["parse"](raw_schema)
    bindings = fixed(contracts["$defs"]["compileBindings"])
    context = fixed(contracts["$defs"]["sourceContext"])
    reused = fixed(contracts["$defs"]["reusedBootstrap"])



def select_compile_profile(value):
    global active_profile, active_compile_source, active_receipt_sha, active_receipt_bytes, bindings
    active_profile = value.get("compileProfile")
    if active_profile is None:
        active_compile_source, active_receipt_sha, active_receipt_bytes = COMPILE_SOURCE, COMPILE_RECEIPT_SHA, 10227
        bindings = fixed(contracts["$defs"]["compileBindings"])
    else:
        need(active_profile == "guardian-e978", "schema")
        provenance = fixed(contracts["$defs"]["guardianCompilerProvenance"])
        active_compile_source = provenance["compileSourceCommit"]
        active_receipt_sha, active_receipt_bytes = provenance["compilerReceiptSha256"], provenance["compilerReceiptBytes"]
        bindings = fixed(contracts["$defs"]["guardianCompileBindings"])


def result_rule(name):
    return "guardian" + name.capitalize() if active_profile and name in ("plan", "admission", "signed", "admitted") else name


def emit(value, name):
    # Bootstrap validation recursively resolves its original global validator.
    # Scope only this emission's callback; preserve original validation and the
    # current held ledger state/ledger checks in the reviewed support library.
    callback = types.FunctionType(support["emit"].__code__, {**support, "validate": validate},
                                  "customer_desktop_emit")
    callback(value, result_rule(name), contracts)


def interrupt(_number, _frame):
    global aborted
    aborted = True
    if support is not None and support.get("ns") is not None:
        support["ns"]["ABORTED"] = True


def held(file, maximum=128 * 1024 ** 2):
    return support["ns"]["read"](custody.hold(file, maximum=maximum), maximum)


def native(args, seconds=30, merge=False):
    return support["native"](args, seconds=seconds, merge=merge)


def private_directory(file):
    info = os.fstat(custody.hold(file, directory=True))
    need(info.st_uid == 501 and stat.S_IMODE(info.st_mode) == 0o700, "custody")


def private_file(file, mode, maximum=128 * 1024 ** 2):
    raw = held(file, maximum)
    info = os.fstat(custody.hold(file, maximum=maximum))
    need(info.st_uid == 501 and stat.S_IMODE(info.st_mode) == mode, "custody")
    return raw


def initialize(input_path, raw_input, value, require_fifo):
    global custody, stage
    stage = "platform"
    need(sys.platform == "darwin" and platform.machine() == "arm64" and os.getuid() == os.geteuid() == 501 and
         (not require_fifo or stat.S_ISFIFO(os.fstat(0).st_mode)), "platform")
    budget = os.environ.get("AGLIT_CUSTOMER_DESKTOP_SIGNING_BUDGET_SECONDS", "")
    need(re.fullmatch(r"[1-9][0-9]{0,2}", budget) is not None and int(budget) <= 900, "deadline")
    public = source_bytes(support["PREREQUISITE"])
    if active_profile:
        expected = fixed(contracts["$defs"]["guardianCompilerProvenance"])["prerequisiteSourceSha256"]
        need(sha(public) == expected, "source")
    else:
        need(sha(public) == PREREQUISITE_SHA == support["PREREQUISITE_SHA"], "source")
    ns = definitions(public, support["PREREQUISITE"], "reviewed_public_desktop_prerequisite")
    ns["ABORTED"] = aborted
    ns["ENV"] = {**support["BASE_ENV"], "GIT_NO_REPLACE_OBJECTS": "1",
                 **{key: os.environ[key] for key in support["QUEUE_KEYS"] if key in os.environ}}
    ns["DEADLINE"] = time.monotonic() + int(budget)
    support["ns"] = ns
    custody = ns["Custody"](501)
    support["custody"] = custody
    for file in (Path(__file__).resolve(), SCHEMA, SUPPORT, support["PREREQUISITE"], input_path):
        custody.hold(file, maximum=1024 * 1024)
    need(sha(held(SUPPORT)) == SUPPORT_SHA and sha(held(SCHEMA)) == SCHEMA_SHA and
         held(support["PREREQUISITE"]) == public and held(input_path, 16384) == raw_input, "custody")
    need(native(["/usr/sbin/sysctl", "-n", "hw.model"]).strip() == b"VirtualMac2,1", "platform")
    stage = "queue"
    need(os.environ.get("AGLIT_DEPLOY_WORK_DIR") in (None, "/Users/admin/.aglit-ai/deploy/aglit-ai") and
         os.getpriority(os.PRIO_PROCESS, 0) == 19 and os.environ.get("AGLIT_LOW_RESOURCE_SERIALIZE") == "1", "queue")
    ns["queues"](custody, 501)
    stage = "source"
    git = ["/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "safe.directory=" + str(REPO)]
    need(native(git + ["rev-parse", "HEAD"]).strip().decode("ascii") == value["toolingSourceCommit"] and
         not native(git + ["status", "--porcelain", "--untracked-files=normal"]).strip(), "source")


def bound_fields(value, raw_input):
    result = {"toolingSourceCommit": value["toolingSourceCommit"], "compileSourceCommit": active_compile_source,
            "inputSha256": sha(raw_input), "compilerReceiptSha256": active_receipt_sha,
            "compileBindings": bindings, "sourceContext": context, "reusedBootstrap": reused}
    if active_profile:
        result.update(compileProfile=active_profile, compiler=fixed(contracts["$defs"]["guardianCompilerProvenance"])["compiler"])
    return result


def packet(root, consumed=False):
    global stage
    stage = "packet"
    need(root.parent == BUILD_ROOT, "custody")
    parent = os.fstat(custody.hold(BUILD_ROOT, directory=True))
    need(parent.st_uid == 501 and not parent.st_mode & 0o022, "custody")
    for folder in (root, root / "packet"):
        private_directory(folder)
    expected = {"packet", "signing-progress.jsonl"}
    if consumed:
        expected |= {"unsigned", "outputs", "signing-receipt.json"}
    need(set(os.listdir(root)) == expected, "custody")
    rows = [{"name": "compilation-receipt.json", "sha256": active_receipt_sha, "bytes": active_receipt_bytes}]
    rows += [{"name": name, "sha256": binding["unsignedSha256"], "bytes": binding["unsignedBytes"]}
             for name, binding in bindings.items()]
    sources = [{"path": binding["sourcePath"], "gitBlob": binding["sourceGitBlob"],
                "bytes": binding["sourceBytes"], "sha256": binding["sourceSha256"]} for binding in bindings.values()] + context
    rows += [{"name": Path(row["path"]).name, "sha256": row["sha256"], "bytes": row["bytes"]} for row in sources]
    need(len(rows) == len({row["name"] for row in rows}) == 12 and
         set(os.listdir(root / "packet")) == {row["name"] for row in rows}, "custody")
    contents = {}
    for row in rows:
        contents[row["name"]] = private_file(root / "packet" / row["name"], 0o400)
        need(len(contents[row["name"]]) == row["bytes"] and sha(contents[row["name"]]) == row["sha256"], "custody")
    receipt = support["parse"](contents["compilation-receipt.json"])
    need(receipt["sourceCommit"] == active_compile_source and receipt["nativePriority"] == 19 and
         identical(receipt["compilerInputs"], sources[:3]) and identical(receipt["contractContext"], context) and
         len(receipt["compiles"]) == 3 and all(receipt[key] is False for key in
             ("executed", "signed", "installed", "factoryBooted", "runtimeReady", "distributionEligible")), "compiler")
    if active_profile:
        need(receipt["allObservedCompilerPidsClosed"] is True and identical(receipt["compiler"], fixed(contracts["$defs"]["guardianCompilerProvenance"])["compiler"]), "compiler")
    for name, binding in bindings.items():
        compile_rows = [row for row in receipt["compiles"] if row["output"]["name"] == name]
        expected_output = {"name": name, "bytes": binding["unsignedBytes"], "sha256": binding["unsignedSha256"]}
        if active_profile:
            expected_output["codePrefixSha256"] = binding["codePrefixSha256"]
        need(len(compile_rows) == 1 and compile_rows[0]["exitCode"] == 0 and
             identical(compile_rows[0]["output"], expected_output), "compiler")
        support["ns"]["macho"](contents[name], 16777228, 0, binding["codePrefixSha256"])
    for row in sources:
        raw = contents[Path(row["path"]).name]
        need(hashlib.sha1(b"blob " + str(len(raw)).encode("ascii") + b"\0" + raw).hexdigest() == row["gitBlob"], "source")
    custody.stable()
    return contents


def verify_reused(value):
    global stage
    stage = "reuse"
    root = Path(value["reusedBootstrapDirectory"])
    need(root.parent == BUILD_ROOT and root.name == "customer-bootstrap-a02b74ef-34c1-42e0-82b1-293214a0c47a", "custody")
    for folder in (root, root / "outputs"):
        private_directory(folder)
    raw = private_file(root / "signing-receipt.json", 0o600, 65536)
    need(len(raw) == reused["receiptBytes"] and sha(raw) == reused["receiptSha256"], "source")
    original = support["parse"](raw)
    schema_raw = held(HERE / "customer-bootstrap-signing.schema.json", 65536)
    need(sha(schema_raw) == BOOTSTRAP_SCHEMA_SHA, "source")
    support["validate"](original, support["parse"](schema_raw)["$defs"]["signed"])
    need(original["toolingSourceCommit"] == reused["toolingSourceCommit"], "source")
    named = {"customer-guest-enrollment": original["worker"], "tart-guest-agent": original["guestAgent"],
             "customer-restore-image": original["restoreHelper"], **original["desktopHelpers"]}
    need(identical(named, reused["binaries"]) and set(os.listdir(root / "outputs")) == set(named), "source")
    for name, row in named.items():
        file = root / "outputs" / name
        raw = private_file(file, 0o755)
        need(len(raw) == row["size"] and sha(raw) == row["sha256"], "signature")
        support["verify_binary"](raw, name, signed=True)
        need(identical(support["native_signature"](file, support["BINARY_ARCHITECTURES"][name]),
                       {key: item for key, item in row.items() if key not in ("size", "sha256")}), "signature")
        native_entitlements(file, support["BINARY_ARCHITECTURES"][name], restore=name == "customer-restore-image")
    custody.stable()


def native_entitlements(file, architectures, restore=False):
    for architecture in architectures:
        raw = native(["/usr/bin/codesign", "--display", "--entitlements", ":-", "--arch", architecture, str(file)])
        actual = plistlib.loads(raw) if raw else {}
        expected = {"com.apple.security.virtualization": True} if restore else {}
        need(identical(actual, expected), "signature")


def signed_current(root):
    private_directory(root / "outputs")
    need(set(os.listdir(root / "outputs")) == set(bindings), "custody")
    result = {}
    for name, binding in bindings.items():
        file = root / "outputs" / name
        raw = private_file(file, 0o755)
        support["ns"]["macho"](raw, 16777228, 0, binding["codePrefixSha256"])
        need(native(["/usr/bin/lipo", "-archs", str(file)]).strip() == b"arm64", "signature")
        result[name] = {"sha256": sha(raw), "size": len(raw), **support["native_signature"](file, ("arm64",))}
        native_entitlements(file, ("arm64",))
    custody.stable()
    return result


def signing_result(value, raw_input, files):
    return {"status": "customer-desktop-signed", **bound_fields(value, raw_input), "nativeUid": 501,
            "nativeModel": "VirtualMac2,1", "developerIdRequirement": support["REQUIREMENT"],
            "hardenedRuntime": True, "secureTimestamp": True, "entitlementsAbsent": True,
            "strictNativeSignatureVerified": True, "codePrefixesVerified": True, "helpers": files,
            "selectedHelpers": {**files, "customer-guest-desktop-observer": reused["binaries"]["customer-guest-desktop-observer"]},
            **READY_FALSE}


def sign(root, value, raw_input, contents):
    global stage
    stage = "staging"
    for name in ("unsigned", "outputs"):
        os.mkdir(root / name, 0o700)
        private_directory(root / name)
    for name, raw in contents.items():
        support["copy_new"](root / "unsigned", name, raw, 0o400)
    for name in bindings:
        support["copy_new"](root / "outputs", name, contents[name], 0o755)
    path = root / "signing-progress.jsonl"
    info = os.lstat(path)
    need(stat.S_ISREG(info.st_mode) and info.st_uid == 501 and info.st_nlink == 1 and
         stat.S_IMODE(info.st_mode) == 0o600 and info.st_size == 0, "progress")
    stamp = lambda row: (row.st_dev, row.st_ino, row.st_uid, row.st_gid, row.st_mode, row.st_nlink)
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_CLOEXEC)
    support.update(progress=fd, progress_path=path, progress_identity=stamp(info))
    need(stamp(os.fstat(fd)) == stamp(info), "progress")
    unlock_path, unlock_sha = support["UNLOCK"], support["UNLOCK_SHA"]
    if active_profile:
        unlock_binding = fixed(contracts["$defs"]["guardianCompilerProvenance"])["unlockSource"]
        need(unlock_binding["path"] == "scripts/deploy/managed-macos-unlock-keychains.py", "source")
        unlock_path, unlock_sha = REPO / unlock_binding["path"], unlock_binding["sha256"]
    unlock = held(unlock_path, 65536)
    need(sha(unlock) == unlock_sha, "source")
    custody.stable()
    support["ns"]["queues"](custody, 501)
    stage = "admission"
    emit({"status": "customer-desktop-signing-admitted", **bound_fields(value, raw_input)}, "admission")
    stage = "unlock"
    os.environ.clear()
    os.environ.update(support["ns"]["ENV"])
    private = {"__name__": "root_approved_private_unlock", "__file__": str(unlock_path)}
    if not active_profile:
        exec(compile(unlock, str(unlock_path), "exec"), private)
    original_argv = sys.argv
    sys.argv = [str(unlock_path)]
    try:
        if active_profile:
            payload = bytearray(sys.stdin.buffer.read(65537))
            items = None
            child = None
            try:
                need(len(payload) <= 65536, "unlock")
                items = json.loads(payload)
                expected = [str(Path.home() / "Library/Keychains" / name) for name in unlock_binding["keychainNames"]]
                need(type(items) is list and len(items) == len(expected) and
                     all(type(item) is dict and set(item) == {"path", "password"} for item in items) and
                     sorted(item["path"] for item in items) == sorted(expected), "unlock")
                support["ns"]["interrupted"]()
                budget = min(75, support["ns"]["DEADLINE"] - time.monotonic())
                need(budget > 0 and sha(held(unlock_path, 65536)) == unlock_sha, "unlock")
                child = subprocess.Popen([sys.executable, "-I", "-S", str(unlock_path)],
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         env=support["ns"]["ENV"], close_fds=True)
                support["ns"]["ACTIVE"] = child
                end = time.monotonic() + budget
                pending = payload
                while True:
                    support["ns"]["interrupted"]()
                    need(os.getppid() == support["ns"]["SUPERVISOR"], "queue")
                    remaining = end - time.monotonic()
                    need(remaining > 0, "deadline")
                    try:
                        output, errors = child.communicate(input=pending, timeout=min(0.1, remaining))
                        break
                    except subprocess.TimeoutExpired as wait:
                        pending = None
                        need(len(wait.output or b"") <= 4096 and len(wait.stderr or b"") <= 4096, "unlock")
                need(child.returncode == 0 and len(output) <= 4096 and len(errors) <= 4096, "unlock")
                expected_result = [{"keychain": Path(item["path"]).name, "unlocked": True} for item in items]
                need(identical(json.loads(output), expected_result), "unlock")
                support["ns"]["interrupted"]()
            finally:
                try:
                    if child is not None:
                        if child.poll() is None:
                            child.terminate()
                            try:
                                child.wait(timeout=2)
                            except subprocess.TimeoutExpired:
                                child.kill()
                                child.wait(timeout=2)
                        for stream in (child.stdin, child.stdout, child.stderr):
                            if stream is not None:
                                stream.close()
                finally:
                    if child is None or child.poll() is not None:
                        support["ns"]["ACTIVE"] = None
                    if type(items) is list:
                        for item in items:
                            if type(item) is dict:
                                item.pop("password", None)
                    items = None
                    payload[:] = b"\0" * len(payload)
                    need(sha(held(unlock_path, 65536)) == unlock_sha, "source")
        else:
            need(private["main"]() == "existing-keychains-unlocked", "unlock")
    finally:
        sys.argv = original_argv
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, interrupt)
    null = os.open("/dev/null", os.O_RDONLY | os.O_CLOEXEC)
    os.dup2(null, 0)
    if null != 0:
        os.close(null)
    stage = "signing"
    for name in bindings:
        file = root / "outputs" / name
        custody.release_below(file)
        native(["/usr/bin/codesign", "--force", "--sign", support["IDENTITY"], "--options", "runtime", "--timestamp", str(file)], seconds=90)
    files = signed_current(root)
    stage = "result"
    custody.stable()
    support["ns"]["queues"](custody, 501)
    for name, raw in contents.items():
        need(held(root / "packet" / name) == held(root / "unsigned" / name) == raw, "custody")
    for name, row in reused["binaries"].items():
        need(sha(held(Path(value["reusedBootstrapDirectory"]) / "outputs" / name)) == row["sha256"], "custody")
    result = signing_result(value, raw_input, files)
    validate(result, contracts["$defs"][result_rule("signed")])
    support["copy_new"](root, "signing-receipt.json", (json.dumps(result, sort_keys=True) + "\n").encode(), 0o600)
    custody.stable()
    emit(result, "signed")


def consume(root, value, raw_input, contents):
    global stage
    stage = "consumer"
    private_directory(root / "unsigned")
    need(set(os.listdir(root / "unsigned")) == set(contents), "custody")
    for name, raw in contents.items():
        need(private_file(root / "unsigned" / name, 0o400) == raw, "custody")
    raw = private_file(root / "signing-receipt.json", 0o600, 65536)
    result = support["parse"](raw)
    validate(result, contracts["$defs"][result_rule("signed")])
    actual = signing_result(value, raw_input, signed_current(root))
    need(identical(result, actual), "signature")
    admitted = {**actual, "status": "customer-desktop-signatures-admitted",
                "signingReceiptSha256": sha(raw), "signingReceiptBytes": len(raw)}
    validate(admitted, contracts["$defs"][result_rule("admitted")])
    custody.stable()
    support["ns"]["queues"](custody, 501)
    return admitted


def main(argv, consumer=False):
    need(len(argv) in (2, 4) and argv[0] == "--input" and (len(argv) == 2 or argv[2:] ==
         (["--admit", "--confirm-root-reviewed-customer-desktop-signatures"] if consumer else
          ["--sign", "--confirm-root-reviewed-customer-desktop-signing"])), "schema")
    load_support()
    need(not aborted, "deadline")
    input_path = Path(argv[1])
    info = os.lstat(input_path)
    need(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600, "custody")
    raw_input = source_bytes(input_path, 16384)
    value = support["parse"](raw_input)
    validate(value, contracts)
    select_compile_profile(value)
    need(os.path.normpath(value["packetDirectory"]) == value["packetDirectory"], "schema")
    if len(argv) == 2:
        plan = {"status": "customer-desktop-signing-plan", **bound_fields(value, raw_input), **READY_FALSE}
        validate(plan, contracts["$defs"][result_rule("plan")])
        print(json.dumps(plan, sort_keys=True))
        return
    initialize(input_path, raw_input, value, require_fifo=not consumer)
    root = Path(value["packetDirectory"]).parent
    contents = packet(root, consumed=consumer)
    verify_reused(value)
    if consumer:
        return consume(root, value, raw_input, contents)
    else:
        sign(root, value, raw_input, contents)


def close():
    if support is not None and support.get("progress") is not None:
        os.close(support["progress"])
        support["progress"] = None
    if custody is not None:
        custody.close()


def failed():
    failure = {"status": "customer-desktop-signing-not-completed", "stage": stage,
               "category": category, **READY_FALSE}
    if contracts is not None:
        validate(failure, contracts["$defs"]["failure"])
        if support.get("progress") is not None:
            emit(failure, "failure")
        else:
            print(json.dumps(failure, sort_keys=True))


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, interrupt)
    try:
        main(sys.argv[1:])
    except BaseException:
        try:
            failed()
        except BaseException:
            pass
        sys.exit(2)
    finally:
        close()
