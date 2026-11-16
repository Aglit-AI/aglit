#!/usr/bin/env python3
"""Build the pinned Apache-2.0 Codex harness in an owned external build directory."""
import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
RELEASE = json.loads((ROOT / "packages/runtime-api/provider/codex-release.json").read_text())
REVISION = RELEASE["revision"]


def run(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True)


parser = argparse.ArgumentParser()
parser.add_argument("--build-dir", type=pathlib.Path, required=True)
parser.add_argument("--target", choices=["aarch64-apple-ios-sim", "aarch64-apple-ios", "aarch64-linux-android", "x86_64-linux-android", "armv7-linux-androideabi", "i686-linux-android"], default="aarch64-apple-ios-sim")
parser.add_argument("--upstream-source", default="https://github.com/openai/codex.git")
parser.add_argument("--android-ndk", type=pathlib.Path)
parser.add_argument("--jobs", type=int)
parser.add_argument("--check", action="store_true")
parser.add_argument("--release", action="store_true")
args = parser.parse_args()
android = "android" in args.target
if not android:
    # Use system Git for pinned submodules. Cargo's bundled Git transport can
    # fail against the V8 mirrors on the macOS build runner.
    os.environ.setdefault("CARGO_NET_GIT_FETCH_WITH_CLI", "true")
if args.jobs is None:
    default_jobs = 2 if android else 3
    args.jobs = int(os.environ.get("CARGO_BUILD_JOBS", str(default_jobs)))
    if android:
        args.jobs = min(args.jobs, default_jobs)
build = args.build_dir.resolve()
if build == ROOT or ROOT in build.parents:
    parser.error("Use an owned build directory outside the source checkout")
build.mkdir(parents=True, exist_ok=True)
upstream = build / "codex-upstream"
fresh_upstream = not upstream.exists()
if fresh_upstream:
    run("git", "clone", "--no-checkout", "--depth", "1", "--single-branch", "--no-local", "--filter=blob:none", args.upstream_source, str(upstream))
head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=upstream, capture_output=True, text=True)
if head.stdout.strip() != REVISION:
    if not fresh_upstream and subprocess.check_output(["git", "status", "--porcelain"], cwd=upstream).strip():
        raise SystemExit("Preserve existing upstream changes; choose a new build directory")
    run("git", "fetch", "--depth", "1", "origin", REVISION, cwd=upstream)
if fresh_upstream or head.stdout.strip() != REVISION or not (upstream / "codex-rs/Cargo.toml").is_file():
    run("git", "checkout", "--detach", REVISION, cwd=upstream)

# Keep the production mobile router on app dynamic tools plus the genuine
# native memories extension. No shell, MCP or other native executor.
run(sys.executable, str(ROOT / "scripts/codex/patch-native-memories.py"),
    "--upstream", str(upstream))
planner = upstream / "codex-rs/core/src/tools/spec_plan.rs"
original = planner.read_text()
# Older builders accidentally patched only the test helper. Remove exactly that
# owned legacy patch when rebuilding its original compiler cache.
legacy_anchor = "    let mut registry = ToolRegistry::default();\n    add_core_tool_sources(&context, &mut registry);"
legacy = """    let mut registry = ToolRegistry::default();
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        append_dynamic_tool_runtimes(&turn_context.dynamic_tools, &mut registry);
        return finalize_tool_router(
            turn_context, model_info, registry, Vec::new(),
            &session.services.tool_search_handler_cache,
        );
    }
    add_core_tool_sources(&context, &mut registry);"""
original = original.replace(legacy, legacy_anchor)
anchor = "    let mut registry = ToolRegistry::with_tool_policy(Arc::clone(&session.tool_policy));\n    add_core_tool_sources(&context, &mut registry);"
prior_mobile_replacement = """    let mut registry = ToolRegistry::with_tool_policy(Arc::clone(&session.tool_policy));
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let memories = extension_tool_executors(session, step_store).into_iter().filter(|executor| {
            let name = executor.tool_name();
            name == ToolName::namespaced("memories", "search") || name == ToolName::namespaced("memories", "read")
                || name == ToolName::namespaced("memories", "list") || name == ToolName::namespaced("memories", "add_ad_hoc_note")
        });
        append_extension_tool_executors(turn_context, model_info, memories, &mut registry);
        append_dynamic_tool_runtimes(dynamic_tools, &mut registry);
        return finalize_tool_router(
            turn_context, model_info, registry, Vec::new(),
            &session.services.tool_search_handler_cache,
        );
    }
    add_core_tool_sources(&context, &mut registry);"""
original = original.replace(prior_mobile_replacement, anchor)
replacement = """    let mut registry = ToolRegistry::with_tool_policy(Arc::clone(&session.tool_policy));
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let memory_consolidation = session.services.thread_extension_data
            .get::<crate::NativeMemoryConsolidationScope>().is_some();
        let memories = extension_tool_executors(session, step_store).into_iter().filter(|executor| {
            let name = executor.tool_name();
            if memory_consolidation {
                return name == ToolName::namespaced("memory_workspace", "list")
                    || name == ToolName::namespaced("memory_workspace", "read")
                    || name == ToolName::namespaced("memory_workspace", "search")
                    || name == ToolName::namespaced("memory_workspace", "write")
                    || name == ToolName::namespaced("memory_workspace", "remove");
            }
            name == ToolName::namespaced("memories", "search") || name == ToolName::namespaced("memories", "read")
                || name == ToolName::namespaced("memories", "list") || name == ToolName::namespaced("memories", "add_ad_hoc_note")
        });
        append_extension_tool_executors(turn_context, model_info, memories, &mut registry);
        if !memory_consolidation {
            append_dynamic_tool_runtimes(dynamic_tools, &mut registry);
        }
        return finalize_tool_router(
            turn_context, model_info, registry, Vec::new(),
            &session.services.tool_search_handler_cache,
        );
    }
    add_core_tool_sources(&context, &mut registry);"""
if replacement not in original:
    if original.count(anchor) != 1:
        raise SystemExit("Pinned production Codex tool registry changed")
    original = original.replace(anchor, replacement, 1)
if planner.read_text() != original:
    planner.write_text(original)

# Model metadata can force code_mode_only even when the feature flag is off.
# Mobile exposes supplied dynamic tools directly, without a standalone JS host process.
tool_modes = upstream / "codex-rs/core/src/tools/mod.rs"
mode_source = tool_modes.read_text()
mode_anchor = "pub(crate) fn requested_tool_mode(turn_context: &TurnContext, model_info: &ModelInfo) -> ToolMode {\n"
mode_replacement = mode_anchor + '    #[cfg(any(target_os = "ios", target_os = "android"))]\n    { return ToolMode::Direct; }\n'
if mode_replacement not in mode_source:
    if mode_source.count(mode_anchor) != 1:
        raise SystemExit("Pinned Codex tool-mode selection changed")
    tool_modes.write_text(mode_source.replace(mode_anchor, mode_replacement))

# Mobile owns durable chat delivery. Upstream client_managed_handoffs suppresses
# response handoffs, but still routes input delegations into a second Codex turn.
# Keep mobile client-managed voice as audio transport only; the shared composer
# delivers each completed request through the existing persisted session path.
realtime = upstream / "codex-rs/core/src/realtime_conversation.rs"
realtime_source = realtime.read_text()
realtime_anchor = "            let maybe_routed_text = match &event {\n"
realtime_replacement = realtime_anchor + """                RealtimeEvent::HandoffRequested(_)
                    if cfg!(any(target_os = "ios", target_os = "android"))
                        && client_managed_handoffs => None,
"""
if realtime_replacement not in realtime_source:
    if realtime_source.count(realtime_anchor) != 1:
        raise SystemExit("Pinned Codex client-managed voice routing changed")
    realtime.write_text(realtime_source.replace(realtime_anchor, realtime_replacement))

# iOS has no OpenSSL CA directory for rustls-native-certs to enumerate. Keep
# mobile WebSockets on Codex's shared CA policy, with Mozilla roots only when
# platform roots are empty and no explicit root-location override was selected.
# This also covers Responses sockets; do not weaken verification or special-case
# only the realtime URL. Desktop builds and custom-CA error paths stay upstream.
mobile_tls_patches = [
    ("http-client/Cargo.toml",
     '[target.\'cfg(target_os = "macos")\'.dependencies]',
     '[target.\'cfg(any(target_os = "ios", target_os = "android"))\'.dependencies]\n'
     'webpki-roots = "=1.0.10"\n\n'
     '[target.\'cfg(target_os = "macos")\'.dependencies]'),
    ("http-client/src/native_roots.rs",
     '    let _ = roots.add_parsable_certificates(certs);\n    roots\n',
     '    let _ = roots.add_parsable_certificates(certs);\n'
     '    #[cfg(any(target_os = "ios", target_os = "android"))]\n'
     '    if roots.is_empty()\n'
     '        && std::env::var_os("SSL_CERT_FILE").is_none()\n'
     '        && std::env::var_os("SSL_CERT_DIR").is_none()\n'
     '    {\n'
     '        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());\n'
     '    }\n    roots\n'),
    ("websocket-client/src/lib.rs",
     '            WebSocketTlsMode::TungsteniteDefault => None,',
     '            WebSocketTlsMode::TungsteniteDefault => {\n'
     '                #[cfg(any(target_os = "ios", target_os = "android"))]\n'
     '                { Some(build_rustls_client_config_with_custom_ca()?) }\n'
     '                #[cfg(not(any(target_os = "ios", target_os = "android")))]\n'
     '                { None }\n'
     '            },'),
]
for relative, anchor, replacement in mobile_tls_patches:
    path = upstream / "codex-rs" / relative
    text = path.read_text()
    if replacement not in text:
        if text.count(anchor) != 1:
            raise SystemExit("Pinned Codex mobile WebSocket TLS changed: " + relative)
        path.write_text(text.replace(anchor, replacement, 1))

if "android" in args.target:
    # Android ARM32 stat uses a wider field than libc::mode_t. Normalize before
    # masking so the same no-follow checks compile on every Android ABI.
    no_follow = upstream / "codex-rs/exec-server/src/no_follow/unix.rs"
    mode_source = no_follow.read_text()
    mode_anchor = "let kind = metadata.st_mode & libc::S_IFMT;"
    mode_replacement = "let kind = (metadata.st_mode as libc::mode_t) & libc::S_IFMT;"
    if mode_source.count(mode_anchor) + mode_source.count(mode_replacement) != 2:
        raise SystemExit("Pinned Codex no-follow mode checks changed")
    if mode_anchor in mode_source:
        no_follow.write_text(mode_source.replace(mode_anchor, mode_replacement))
    # Rust1.95's Android std reports Unsupported for File::lock. Use bionic
    # flock with identical blocking/shared/ownership semantics; never skip locks.
    lock_files = ["core/src/installation_id.rs", "rollout/src/writer_lock.rs",
                  "rollout/src/maintenance.rs", "message-history/src/lib.rs",
                  "message-history/src/batch.rs", "rmcp-client/src/oauth/store_lock.rs",
                  "login/src/auth/storage.rs"]
    lock_helper = (ROOT / "scripts/mobile/android-file-lock.rs").read_text()
    for relative in lock_files:
        path = upstream / "codex-rs" / relative
        text = path.read_text()
        original = text
        marker = "mod aglit_android_file_lock {"
        if marker in text:
            start = text.rfind("\n#[allow(dead_code)]\n" + marker)
            if start < 0 or not text.endswith("\n}\n"):
                raise SystemExit("Preserve changed Android file-lock adapter: " + relative)
            text = text[:start]
        else:
            text, count = re.subn(r"(?<![\w.])((?:self\.)?(?:file|history_file))\.(lock|lock_shared|try_lock|try_lock_shared|unlock)\(\)",
                                 r"aglit_android_file_lock::\2(&\1)", text)
            if count == 0:
                raise SystemExit("Pinned Android file-lock adapter changed: " + relative)
        text += "\n#[allow(dead_code)]\n" + marker + "\n" + lock_helper + "\n}\n"
        if text != original:
            path.write_text(text)

crate = build / "aglit-codex-embed"
crate.mkdir(exist_ok=True)
source = ROOT / "packages/mobile-app/native/codex"
def copy_native_source(source_file, destination):
    # A fresh frozen checkout has new timestamps even when its Rust inputs match.
    target = pathlib.Path(destination)
    if not android or not target.is_file() or target.read_bytes() != pathlib.Path(source_file).read_bytes():
        shutil.copy2(source_file, destination)
    return destination


shutil.copytree(source / "src", crate / "src", dirs_exist_ok=True, copy_function=copy_native_source)
manifest = (source / "Cargo.toml.in").read_text().replace("@CODEX_RS@", str(upstream / "codex-rs"))
# Preserve the pinned upstream dependency replacements in this standalone crate.
upstream_manifest = (upstream / "codex-rs/Cargo.toml").read_text()
workspace_version = re.search(r'\[workspace.package\]\s*version = "([^"]+)"', upstream_manifest)
if not workspace_version or workspace_version.group(1) != RELEASE["version"]:
    raise SystemExit("Native Codex version differs from the shared runtime catalog")
manifest += "\n" + upstream_manifest[upstream_manifest.index("[patch.crates-io]"):]
if not (crate / "Cargo.lock").exists():
    shutil.copyfile(upstream / "codex-rs/Cargo.lock", crate / "Cargo.lock")
if android:
    import runpy
    runpy.run_path(str(ROOT / "scripts/mobile/android-pagable.py"))["prepare"](crate, build, args.target, manifest)
else:
    (crate / "Cargo.toml").write_text(manifest)

if "android" in args.target:
    if not args.android_ndk:
        parser.error("Android builds require --android-ndk")
    host = "darwin-x86_64" if os.uname().sysname == "Darwin" else "linux-x86_64"
    tools = args.android_ndk.resolve() / "toolchains/llvm/prebuilt" / host / "bin"
    compiler_target = "armv7a-linux-androideabi" if args.target == "armv7-linux-androideabi" else args.target
    compiler = tools / (compiler_target + "24-clang")
    if not compiler.is_file():
        parser.error("Configured Android NDK compiler is unavailable")
    key = args.target.replace("-", "_")
    os.environ["CARGO_TARGET_" + key.upper() + "_LINKER"] = str(compiler)
    os.environ["CC_" + key] = str(compiler)
    os.environ["CXX_" + key] = str(compiler) + "++"
    os.environ["AR_" + key] = str(tools / "llvm-ar")
    os.environ["ANDROID_NDK_ROOT"] = str(args.android_ndk.resolve())
    os.environ["PATH"] = str(tools) + os.pathsep + os.environ["PATH"]
if args.jobs < 1:
    parser.error("--jobs must be positive")
# MXC's desktop runner is intentionally unavailable on mobile. Its dispatch
# functions already reject unsupported hosts before reaching these log calls,
# but Rust still resolves the desktop-only module while compiling mobile.
# Patch only the exact pinned dependency in this build's owned Cargo cache.
cargo_home = os.environ.get("CARGO_HOME")
if not cargo_home:
    parser.error("Mobile builds require an explicit owned CARGO_HOME")
dispatch_pattern = "git/checkouts/mxc-*/b211201*/src/mxc-sdk/src/core/mxc_engine/dispatch.rs"
dispatches = list(pathlib.Path(cargo_home).glob(dispatch_pattern))
if not dispatches:
    run("cargo", "fetch", "--target", args.target, cwd=crate)
    dispatches = list(pathlib.Path(cargo_home).glob(dispatch_pattern))
patched = 0
for dispatch in dispatches:
    dependency = dispatch.parents[5]
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=dependency, text=True).strip()
    if revision != "b21120168d70befe12356411423266bfef168446":
        continue
    original = dispatch.read_text()
    anchor = "    crate::mxc_engine::run::log_policy_hash(request, logger);"
    replacement = '    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]\n' + anchor
    unpatched = original.replace(replacement, anchor)
    if hashlib.sha256(unpatched.encode()).hexdigest() != "0a0cd016b05ce635a3f57d940c286cd9c68eebeebf5d6a0e8d8616d0f7a3579f" or unpatched.count(anchor) != 2:
        raise SystemExit("Pinned MXC mobile dispatch changed")
    patched_source = unpatched.replace(anchor, replacement)
    if original != patched_source:
        dispatch.write_text(patched_source)
    patched += 1
if patched != 1:
    raise SystemExit("Expected exactly one pinned MXC dependency checkout")
command = ["cargo", "check" if args.check else "build", "--lib", "--target", args.target, "--jobs", str(args.jobs)]
if args.release:
    command.append("--release")
run(*command, cwd=crate)
licenses = build / "licenses"
licenses.mkdir(exist_ok=True)
for name in ["LICENSE", "NOTICE"]:
    shutil.copyfile(upstream / name, licenses / ("Codex-" + name))
if not args.check:
    target = pathlib.Path(os.environ.get("CARGO_TARGET_DIR", str(crate / "target")))
    print(target / args.target / ("release" if args.release else "debug") / "libaglit_mobile_codex.a")
