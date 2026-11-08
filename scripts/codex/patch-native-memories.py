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
            '#[path = "aglit_memories.rs"]\nmod aglit_memories;\n\nuse std::sync::Arc;\nuse std::sync::Weak;')
    replace("codex-rs/core/src/tools/handlers/extension_tools.rs",
            "            self.0\n                .handle(to_extension_call(&invocation, environments).await)\n                .await",
            "            if let Some(result) = aglit_memories::remote_read(&invocation).await {\n                return result;\n            }\n            let output = self.0\n                .handle(to_extension_call(&invocation, environments).await)\n                .await?;\n            Ok(aglit_memories::federate(&invocation, output).await)")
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

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--upstream", type=Path, required=True)
    options = parser.parse_args()
    apply(options.upstream.resolve(), Path(__file__).resolve().parents[2])
