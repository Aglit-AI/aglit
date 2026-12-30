"""Content-bound cache for completed Android native preparation, not release acceptance."""
import hashlib
import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile

PROXY_REVISION = "ceb045a129d43f805e93a5e4aef3a59b108f34f7"

TARGETS = {"arm64-v8a": "aarch64-linux-android", "armeabi-v7a": "armv7-linux-androideabi",
           "x86_64": "x86_64-linux-android", "x86": "i686-linux-android"}

# Android's native producers and the repository files they read. Browser, iOS,
# and development tooling under scripts/mobile do not feed these compilers.
ANDROID_BUILD_INPUTS = (
    "scripts/mobile/android-native-inputs.py",
    "scripts/mobile/android_native_cache.py",
    "scripts/mobile/build-codex-embed.py",
    "scripts/mobile/android-file-lock.rs",
    "scripts/mobile/android-pagable.py",
    "scripts/mobile/cli-proxy-embed/build.py",
    "scripts/mobile/cli-proxy-embed/main.go",
    "scripts/mobile/cli-proxy-embed/pool_loopback.go",
    "packages/mobile-app/native/project-smb/client.go",
    "packages/mobile-app/native/project-smb/peer/peer.go",
    "packages/mobile-app/native/project-smb/go.mod",
    "packages/mobile-app/native/project-smb/go.sum",
    "scripts/codex/patch-native-memories.py",
    "scripts/codex/native-memory-backend.rs",
    "scripts/codex/native-memory-cli.rs",
    "scripts/codex/native-memory-reader.rs",
    "scripts/codex/native-memory-service.rs",
)


def digest(path, owned=False):
    path = pathlib.Path(path)
    if path.is_symlink():
        raise ValueError("Real native input file required")
    with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb") as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size > 2147483648 or (owned and (
                before.st_uid != os.getuid() or before.st_mode & 0o022)):
            raise ValueError("Original native cache owner required")
        value = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
        after = os.fstat(stream.fileno())
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
                after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
            raise ValueError("Native input changed during inspection")
        return {"bytes": after.st_size, "sha256": value.hexdigest()}


def toolchain_identity(ndk, environment):
    go = pathlib.Path.home() / ".aglit-ai/toolchains/go1.26.10/bin/go"
    host = "darwin-x86_64" if sys.platform == "darwin" else "linux-x86_64"
    clang = (ndk / "toolchains/llvm/prebuilt" / host / "bin/clang").resolve(strict=True)
    return {
        "rust": subprocess.check_output(["rustc", "-vV"], env=environment, text=True).strip(),
        "cargo": subprocess.check_output(["cargo", "-V"], env=environment, text=True).strip(),
        "go": subprocess.check_output([str(go), "version"], env=environment, text=True).strip(),
        "goBinary": digest(go),
        "ndk": digest(ndk / "source.properties"),
        "clang": digest(clang),
        "python": sys.version,
    }


def input_signature(root, build, ndk, environment, commands, *, legacy=False):
    # Legacy signatures are only used to verify retained, historical records.
    inputs = {} if legacy else {name: digest(root / name) for name in ANDROID_BUILD_INPUTS}
    directories = [root / "packages/mobile-app/native/codex"]
    if legacy:
        directories.append(root / "scripts/mobile")
    for directory in directories:
        for path in sorted(directory.rglob("*")):
            if path.is_file() and "__pycache__" not in path.parts and path.suffix != ".pyc":
                inputs[path.relative_to(root).as_posix()] = digest(path)
    release = root / "packages/runtime-api/provider/codex-release.json"
    inputs[release.relative_to(root).as_posix()] = digest(release)
    lock = build / "aglit-codex-embed/Cargo.lock"
    archive = pathlib.Path(commands[1][commands[1].index("--source-archive") + 1])
    go_names = {"GOOS", "GOARCH", "GOFLAGS", "CGO_ENABLED", "CGO_CFLAGS", "CGO_CXXFLAGS",
                "CGO_LDFLAGS", "GOTOOLCHAIN", "GOEXPERIMENT", "SOURCE_DATE_EPOCH"}
    if not legacy:
        go_names.update({"CGO_LDFLAGS_ALLOW", "CGO_LDFLAGS_DISALLOW"})
    compiler_environment = {key: value for key, value in environment.items()
                            if key.startswith(("RUST", "CARGO_", "CC_", "CXX_", "AR_")) or
                            key in go_names or key in {"CC", "CXX", "AR", "CFLAGS", "CXXFLAGS", "LDFLAGS", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH"}}
    if not legacy:
        # Cargo's worker cap changes scheduling, and the Go producer sets its own.
        for name in ("CARGO_BUILD_JOBS", "GOMAXPROCS"):
            compiler_environment.pop(name, None)
    # The two entrypoints are already bound by their tracked file digests.
    # A different frozen source directory must not invalidate native outputs
    # when the commands, compiler environment and input bytes are identical.
    command_inputs = commands
    if not legacy:
        entrypoints = {
            str(root / name): name
            for name in ("scripts/mobile/build-codex-embed.py", "scripts/mobile/cli-proxy-embed/build.py")
        }
        command_inputs = [
            [argv[0], {"trackedEntrypoint": entrypoints[argv[1]]}, *argv[2:]]
            if argv[1] in entrypoints else argv
            for argv in commands
        ]
    value = {"version": 1 if legacy else 3, "inputs": inputs, "commands": command_inputs,
             "toolchain": toolchain_identity(ndk, environment),
             "cargoLock": digest(lock) if lock.exists() else None,
             "proxySourceArchive": digest(archive), "environment": compiler_environment}
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def outputs(abi):
    target = TARGETS[abi]
    return ["aglit-codex-embed/target/" + target + "/release/libaglit_mobile_codex.a",
            "proxy/" + abi + "/libaglit_mobile_proxy.so",
            "proxy/" + abi + "/libaglit_mobile_proxy.h",
            "proxy/" + abi + "/CLIProxyAPI-LICENSE",
            "licenses/Codex-LICENSE", "licenses/Codex-NOTICE"]


def cache_file(build, abi, create=False):
    if abi not in TARGETS or build.resolve() != build or build.stat().st_uid != os.getuid():
        raise ValueError("Original Android native cache required")
    directory = build / "compiled-inputs-v1"
    if create:
        directory.mkdir(mode=0o700, exist_ok=True)
    if directory.exists():
        entry = directory.lstat()
        if not stat.S_ISDIR(entry.st_mode) or entry.st_uid != os.getuid() or entry.st_mode & 0o077:
            raise ValueError("Private native cache directory required")
    file = directory / (abi + ".json")
    if file.exists() or file.is_symlink():
        entry = file.lstat()
        if not stat.S_ISREG(entry.st_mode) or entry.st_uid != os.getuid() or entry.st_mode & 0o077:
            raise ValueError("Private native cache record required")
    return file


def load_cache(build, abi, signature):
    file = cache_file(build, abi)
    if not file.exists():
        return False
    if file.is_symlink() or file.stat().st_uid != os.getuid() or file.stat().st_mode & 0o077:
        raise ValueError("Private native cache record required")
    if file.stat().st_size > 65536:
        raise ValueError("Bounded native cache record required")
    try:
        value = json.loads(file.read_text())
        if set(value) != {"kind", "version", "abi", "inputSha256", "outputs", "provenance"} or (
                value["kind"], value["version"], value["abi"], value["inputSha256"]) != (
                "aglit-android-compiled-inputs-v1", 1, abi, signature):
            return False
        if set(value["outputs"]) != set(outputs(abi)):
            return False
        return all(digest(build / path, owned=True) == value["outputs"][path] for path in outputs(abi))
    except (FileNotFoundError, json.JSONDecodeError, KeyError, TypeError):
        return False


def store_cache(build, abi, signature, provenance):
    file = cache_file(build, abi, create=True)
    records = {path: digest(build / path, owned=True) for path in outputs(abi)}
    value = {"kind": "aglit-android-compiled-inputs-v1", "version": 1, "abi": abi,
             "inputSha256": signature, "outputs": records, "provenance": provenance}
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=file.parent, prefix=".completed-", delete=False) as stream:
            temporary = pathlib.Path(stream.name)
            os.fchmod(stream.fileno(), 0o600)
            encoded = json.dumps(value, sort_keys=True)
            if len(encoded.encode()) > 65536:
                raise ValueError("Bounded native cache record required")
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, file)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()

def native_commands(root, build, ndk, abi):
    target = TARGETS[abi]
    proxy = build / "proxy" / abi
    return [
        [sys.executable, str(root / "scripts/mobile/build-codex-embed.py"),
         "--build-dir", str(build), "--android-ndk", str(ndk),
         "--target", target, "--release"],
        [sys.executable, str(root / "scripts/mobile/cli-proxy-embed/build.py"),
         "--source-archive", str(pathlib.Path.home() / f".aglit-ai/toolchains/cliproxyapi-{PROXY_REVISION}.tar.gz"),
         "--go", str(pathlib.Path.home() / ".aglit-ai/toolchains/go1.26.10/bin/go"),
         "--output", str(proxy), "--cache-root", str(build / "go-cache"),
         "--target", "android", "--android-abi", abi, "--android-ndk", str(ndk)],
    ]
