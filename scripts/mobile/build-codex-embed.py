#!/usr/bin/env python3
"""Build the pinned Apache-2.0 Codex harness in an owned external build directory."""
import argparse
import os
import pathlib
import re
import shutil
import subprocess

REVISION = "6ff1e1ca3b30fc8b914720681fcf5fe62e95f856"  # rust-v0.166.0
ROOT = pathlib.Path(__file__).resolve().parents[2]


def run(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True)


parser = argparse.ArgumentParser()
parser.add_argument("--build-dir", type=pathlib.Path, required=True)
parser.add_argument("--target", choices=["aarch64-apple-ios-sim", "aarch64-apple-ios", "aarch64-linux-android", "x86_64-linux-android", "armv7-linux-androideabi", "i686-linux-android"], default="aarch64-apple-ios-sim")
parser.add_argument("--upstream-source", default="https://github.com/openai/codex.git")
parser.add_argument("--android-ndk", type=pathlib.Path)
parser.add_argument("--jobs", type=int, default=3)
parser.add_argument("--check", action="store_true")
parser.add_argument("--release", action="store_true")
args = parser.parse_args()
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

# The mini computer supplies all tools through app-server dynamic tool calls.
# On mobile, register no native shell/filesystem/MCP/extension tool executors.
# The normal Codex conversation, OAuth, streaming, compaction and tool loop remain upstream.
planner = upstream / "codex-rs/core/src/tools/spec_plan.rs"
original = planner.read_text()
anchor = "    let mut registry = ToolRegistry::default();\n    add_core_tool_sources(&context, &mut registry);"
replacement = """    let mut registry = ToolRegistry::default();
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        append_dynamic_tool_runtimes(&turn_context.dynamic_tools, &mut registry);
        return finalize_tool_router(
            turn_context, model_info, registry, Vec::new(),
            &session.services.tool_search_handler_cache,
        );
    }
    add_core_tool_sources(&context, &mut registry);"""
if replacement not in original:
    if original.count(anchor) != 1:
        raise SystemExit("Pinned Codex tool registry changed")
    planner.write_text(original.replace(anchor, replacement, 1))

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

if "android" in args.target:
    # Android ARM32 stat uses a wider field than libc::mode_t. Normalize before
    # masking so the same no-follow checks compile on every Android ABI.
    no_follow = upstream / "codex-rs/exec-server/src/no_follow/unix.rs"
    mode_source = no_follow.read_text()
    mode_anchor = "let kind = metadata.st_mode & libc::S_IFMT;"
    mode_replacement = "let kind = (metadata.st_mode as libc::mode_t) & libc::S_IFMT;"
    if mode_source.count(mode_anchor) + mode_source.count(mode_replacement) != 2:
        raise SystemExit("Pinned Codex no-follow mode checks changed")
    no_follow.write_text(mode_source.replace(mode_anchor, mode_replacement))
    # Rust1.95's Android std reports Unsupported for File::lock. Use bionic
    # flock with identical blocking/shared/ownership semantics; never skip locks.
    lock_files = ["core/src/installation_id.rs", "rollout/src/writer_lock.rs",
                  "rollout/src/maintenance.rs", "message-history/src/lib.rs",
                  "message-history/src/batch.rs", "rmcp-client/src/oauth/store_lock.rs"]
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
            text, count = re.subn(r"\b(file|history_file)\.(lock|lock_shared|try_lock|try_lock_shared|unlock)\(\)",
                                 r"aglit_android_file_lock::\2(&\1)", text)
            if count == 0:
                raise SystemExit("Pinned Android file-lock adapter changed: " + relative)
        text += "\n#[allow(dead_code)]\n" + marker + "\n" + lock_helper + "\n}\n"
        if text != original:
            path.write_text(text)

crate = build / "aglit-codex-embed"
crate.mkdir(exist_ok=True)
source = ROOT / "packages/mobile-app/native/codex"
shutil.copytree(source / "src", crate / "src", dirs_exist_ok=True)
manifest = (source / "Cargo.toml.in").read_text().replace("@CODEX_RS@", str(upstream / "codex-rs"))
# Preserve the pinned upstream dependency replacements in this standalone crate.
upstream_manifest = (upstream / "codex-rs/Cargo.toml").read_text()
manifest += "\n" + upstream_manifest[upstream_manifest.index("[patch.crates-io]"):]
(crate / "Cargo.toml").write_text(manifest)
if not (crate / "Cargo.lock").exists():
    shutil.copyfile(upstream / "codex-rs/Cargo.lock", crate / "Cargo.lock")
if args.target == "armv7-linux-androideabi":
    import runpy
    runpy.run_path(str(ROOT / "scripts/mobile/android-pagable.py"))["prepare"](crate, build, args.target)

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
