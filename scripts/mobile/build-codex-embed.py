#!/usr/bin/env python3
"""Build the pinned Apache-2.0 Codex harness in an owned external build directory."""
import argparse
import os
import pathlib
import shutil
import subprocess

REVISION = "be2951ea34f0d295ed0becf97079f92fa5f6950e"
ROOT = pathlib.Path(__file__).resolve().parents[2]


def run(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True)


parser = argparse.ArgumentParser()
parser.add_argument("--build-dir", type=pathlib.Path, required=True)
parser.add_argument("--target", choices=["aarch64-apple-ios-sim", "aarch64-apple-ios"], default="aarch64-apple-ios-sim")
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
    run("git", "clone", "--no-checkout", "--filter=blob:none", "https://github.com/openai/codex.git", str(upstream))
head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=upstream, capture_output=True, text=True)
if head.stdout.strip() != REVISION:
    if not fresh_upstream and subprocess.check_output(["git", "status", "--porcelain"], cwd=upstream).strip():
        raise SystemExit("Preserve existing upstream changes; choose a new build directory")
    run("git", "fetch", "--depth", "1", "origin", REVISION, cwd=upstream)
    run("git", "checkout", "--detach", REVISION, cwd=upstream)

# The mini computer supplies all tools through app-server dynamic tool calls.
# On iOS, register no native shell/filesystem/MCP/extension tool executors.
# The normal Codex conversation, OAuth, streaming, compaction and tool loop remain upstream.
planner = upstream / "codex-rs/core/src/tools/spec_plan.rs"
original = planner.read_text()
anchor = "    let mut registry = ToolRegistry::default();\n    add_core_tool_sources(&context, &mut registry);"
replacement = """    let mut registry = ToolRegistry::default();
    #[cfg(target_os = "ios")]
    {
        append_dynamic_tool_runtimes(&turn_context.dynamic_tools, &mut registry);
        return finalize_tool_router(
            turn_context, model_info, registry, Vec::new(),
            &session.services.tool_search_handler_cache,
        );
    }
    add_core_tool_sources(&context, &mut registry);"""
if replacement not in original:
    if original.count(anchor) != 2:
        raise SystemExit("Pinned Codex tool registry changed")
    planner.write_text(original.replace(anchor, replacement, 1))

# Model metadata can force code_mode_only even when the feature flag is off.
# iOS exposes supplied dynamic tools directly; it has no standalone JS host process.
tool_modes = upstream / "codex-rs/core/src/tools/mod.rs"
mode_source = tool_modes.read_text()
mode_anchor = "pub(crate) fn requested_tool_mode(turn_context: &TurnContext, model_info: &ModelInfo) -> ToolMode {\n"
mode_replacement = mode_anchor + '    #[cfg(target_os = "ios")]\n    { return ToolMode::Direct; }\n'
if mode_replacement not in mode_source:
    if mode_source.count(mode_anchor) != 1:
        raise SystemExit("Pinned Codex tool-mode selection changed")
    tool_modes.write_text(mode_source.replace(mode_anchor, mode_replacement))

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
command = ["cargo", "check" if args.check else "build", "--lib", "--target", args.target, "--jobs", "3"]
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
