#!/usr/bin/env python3
"""Apply the pinned, opt-in native Codex memory backend bridge.

This changes Codex's existing memories.search executor. It does not register an
MCP tool or enable memories in stock Codex. The owner must supply a verified
host dispatcher before enabling AGLIT_CODEX_FEDERATED_MEMORY for a child.
"""
import argparse
import json
from pathlib import Path
import subprocess

def apply(upstream: Path, repository: Path):
    release = json.loads((repository / "packages/runtime-api/provider/codex-release.json").read_text())
    revision = subprocess.check_output(["git", "-C", str(upstream), "rev-parse", "HEAD"], text=True).strip()
    if revision != release["revision"]:
        raise RuntimeError("Native memory patch requires the exact pinned Codex revision")
    changes = {}
    def replace(relative, before, after):
        path = upstream / relative
        text = changes.get(path, path.read_text())
        if after in text:
            return
        if text.count(before) != 1:
            raise RuntimeError(f"Native memory patch anchor changed: {relative}")
        changes[path] = text.replace(before, after, 1)
    replace("codex-rs/core/src/tools/handlers/dynamic.rs",
            "async fn request_dynamic_tool(",
            "pub(super) async fn request_dynamic_tool(")
    replace("codex-rs/core/src/tools/handlers/extension_tools.rs",
            "use std::sync::Arc;\nuse std::sync::Weak;",
            '#[path = "aglit_memories.rs"]\npub(crate) mod aglit_memories;\n\nuse std::sync::Arc;\nuse std::sync::Weak;')
    replace("codex-rs/core/src/tools/handlers/extension_tools.rs",
            "            self.0\n                .handle(to_extension_call(&invocation, environments).await)\n                .await",
            "            if let Some(result) = aglit_memories::remote_search(&invocation).await {\n                return result;\n            }\n            if let Some(result) = aglit_memories::remote_read(&invocation).await {\n                return result;\n            }\n            let output = self.0\n                .handle(to_extension_call(&invocation, environments).await)\n                .await?;\n            Ok(aglit_memories::federate(&invocation, output).await)")
    replace("codex-rs/ext/memories/src/lib.rs", "mod backend;", "pub mod backend;")
    replace("codex-rs/ext/memories/src/lib.rs", "mod local;", "pub mod local;")
    replace("codex-rs/ext/memories/src/local.rs", "pub(crate) struct LocalMemoriesBackend", "pub struct LocalMemoriesBackend")
    replace("codex-rs/ext/memories/src/local.rs", "pub(crate) fn from_memory_root", "pub fn from_memory_root")
    reader = (repository / "scripts/codex/native-memory-reader.rs").read_text()
    reader_target = upstream / "codex-rs/ext/memories/src/bin/aglit-codex-memory-backend.rs"
    if reader_target.exists() and reader_target.read_text() != reader:
        raise RuntimeError("Preserve the existing native memory reader before replacing it")
    replace("codex-rs/features/src/lib.rs",
            'id: Feature::MemoryTool,\n        key: "memories",\n        stage: Stage::Stable,\n        default_enabled: false,',
            'id: Feature::MemoryTool,\n        key: "memories",\n        stage: Stage::Stable,\n        default_enabled: true,')
    replace("codex-rs/config/src/types.rs", "            dedicated_tools: false,", "            dedicated_tools: true,")
    replace("codex-rs/ext/memories/src/tools/search.rs",
            "Search Codex memory files for substring matches, optionally normalizing separators or requiring all query substrings on the same line or within a line window.",
            "Search Codex memory files across this account's reachable devices. Device-prefixed matches can be read with memories.read. Truncated results can include an offline device. Match query substrings, optionally normalizing separators or requiring them on the same line or within a line window.")
    core_library = upstream / "codex-rs/core/src/lib.rs"
    library = changes.get(core_library, core_library.read_text())
    exported = "pub use tools::handlers::extension_tools::aglit_memories::{adopt_global_memory_sharing, validate_native_memory_harness, pin_native_memory_owner};"
    if exported not in library:
        changes[core_library] = library + "\n" + exported + "\n"
    replace("codex-rs/cli/src/main.rs",
            "fn main() -> anyhow::Result<()> {\n    codex_build_info::initialize!();",
            '#[path = "aglit_memories_cli.rs"]\nmod aglit_memories_cli;\n\nfn main() -> anyhow::Result<()> {\n    if aglit_memories_cli::run()? { return Ok(()); }\n    codex_build_info::initialize!();')
    service = (repository / "scripts/codex/native-memory-service.rs").read_text()
    service_target = upstream / "codex-rs/ext/memories/src/aglit_backend.rs"
    if service_target.exists() and service_target.read_text() != service:
        raise RuntimeError("Preserve the existing native memory service before replacing it")
    memory_library = upstream / "codex-rs/ext/memories/src/lib.rs"
    memory_exports = changes.get(memory_library, memory_library.read_text())
    if "pub mod aglit_backend;" not in memory_exports:
        changes[memory_library] = memory_exports + "\npub mod aglit_backend;\n"
    cli = (repository / "scripts/codex/native-memory-cli.rs").read_text()
    cli_target = upstream / "codex-rs/cli/src/aglit_memories_cli.rs"
    if cli_target.exists() and cli_target.read_text() != cli:
        raise RuntimeError("Preserve the existing native memory CLI before replacing it")
    replace("codex-rs/cli/src/main.rs",
            "        .unwrap_or_else(|error| error.exit());\n    // Retain the launch target through TUI exit, even if a launcher changes selection.",
            "        .unwrap_or_else(|error| error.exit());\n    // The owned harness must not attach to an existing stock Codex daemon.\n    interactive.no_daemon = true;\n    // Retain the launch target through TUI exit, even if a launcher changes selection.")
    source = (repository / "scripts/codex/native-memory-backend.rs").read_text()
    target = upstream / "codex-rs/core/src/tools/handlers/aglit_memories.rs"
    if target.exists() and target.read_text() != source:
        raise RuntimeError("Preserve the existing native memory patch before replacing it")
    # All anchors are checked before the first mutation.
    for path, text in changes.items():
        path.write_text(text)
    if not target.exists():
        target.write_text(source)
    if not reader_target.exists():
        reader_target.parent.mkdir(parents=True, exist_ok=True)
        reader_target.write_text(reader)
    if not service_target.exists():
        service_target.write_text(service)
    if not cli_target.exists():
        cli_target.write_text(cli)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--upstream", type=Path, required=True)
    options = parser.parse_args()
    apply(options.upstream.resolve(), Path(__file__).resolve().parents[2])
