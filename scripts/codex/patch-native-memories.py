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
    # Both reserved Core sources, never a client/model role, mint native file authority.
    replace('codex-rs/core/src/session/session.rs',
            '        thread_extension_data.insert(crate::context::GuardianReviewEvidence::default());',
            '        thread_extension_data.insert(crate::context::GuardianReviewEvidence::default());\n        if matches!(&session_configuration.session_source,\n            SessionSource::Internal(codex_protocol::protocol::InternalSessionSource::MemoryConsolidation))\n            && matches!(session_configuration.thread_source.as_ref(), Some(ThreadSource::MemoryConsolidation)) {\n            thread_extension_data.insert(crate::NativeMemoryConsolidationScope::new(\n                config.codex_home.join(config.memories.version.directory_name()).to_path_buf()));\n        }')
    # Only scoped internal native memory calls bypass the external main-agent tool hook.
    replace('codex-rs/core/src/tools/registry.rs',
            '    fn pre_tool_use_payload(&self, invocation: &ToolInvocation) -> Option<PreToolUsePayload> {\n        let ToolPayload::Function',
            '    fn pre_tool_use_payload(&self, invocation: &ToolInvocation) -> Option<PreToolUsePayload> {\n        if crate::tools::handlers::extension_tools::aglit_memories::is_internal_memory_call(invocation) {\n            return None;\n        }\n        let ToolPayload::Function')
    # Internal consolidation cannot retain shell, general filesystem, hosted or app tools.
    replace('codex-rs/core/src/tools/registry.rs',
            '    pub(crate) fn with_tool_policy(tool_policy: Arc<ToolPolicy>) -> Self {',
            '    pub(crate) fn retain_internal_memory_workspace(&mut self) {\n        self.tools.retain(|name, _| name.namespace.as_deref() == Some("memory_workspace")\n            && matches!(name.name.as_str(), "list" | "read" | "search" | "write" | "remove"));\n    }\n\n    pub(crate) fn with_tool_policy(tool_policy: Arc<ToolPolicy>) -> Self {')
    # Apply the internal-only boundary after all normal native registrations.
    replace('codex-rs/core/src/tools/spec_plan.rs',
            '    let hosted_specs = hosted_model_tool_specs(\n        turn_context,\n        model_info,\n        standalone_web_search_tool.as_slice(),\n    );\n\n    finalize_tool_router(',
            '    let mut hosted_specs = hosted_model_tool_specs(\n        turn_context,\n        model_info,\n        standalone_web_search_tool.as_slice(),\n    );\n    if session.services.thread_extension_data.get::<crate::NativeMemoryConsolidationScope>().is_some() {\n        registry.retain_internal_memory_workspace();\n        hosted_specs.clear();\n    }\n\n    finalize_tool_router(')
    # Adjust only the native internal consolidator instructions to its actual file tools.
    replace('codex-rs/ext/memories/src/extension.rs',
            '        Box::pin(async move {\n            let Some(config) = thread_store.get::<MemoriesExtensionConfig>() else {',
            '        Box::pin(async move {\n            if thread_store.get::<codex_core::NativeMemoryConsolidationScope>().is_some() {\n                return vec![PromptFragment::developer_policy(\n                    "You are the native internal memory consolidator. Follow the existing consolidation workflow using only memory_workspace.list/read/search/write/remove. All paths are relative to your fixed native memory workspace. Read complete existing Markdown before changing it and pass exact expected_text; use null only for a new file. No shell, general filesystem, app, network, or delegation tools are available. Preserve unrelated memory files.".to_string(),\n                    ContentItemKind("aglit_native_memory_workspace".to_string()))];\n            }\n            let Some(config) = thread_store.get::<MemoriesExtensionConfig>() else {')
    # Normal tools stay gated; only the genuine reserved native worker receives file operations.
    replace('codex-rs/ext/memories/src/extension.rs',
            '\n        let Some(config) = thread_store.get::<MemoriesExtensionConfig>() else {\n            return Vec::new();\n        };\n        if !config.enabled || !config.dedicated_tools {',
            '\n        if let Some(scope) = thread_store.get::<codex_core::NativeMemoryConsolidationScope>() {\n            return crate::aglit_backend::consolidation_tools(scope.as_ref().clone());\n        }\n        let Some(config) = thread_store.get::<MemoriesExtensionConfig>() else {\n            return Vec::new();\n        };\n        if !config.enabled || !config.dedicated_tools {')
    # Recognize owned interactive Aglit roots without including ephemeral, exec or subagent rollouts.
    replace('codex-rs/rollout/src/lib.rs',
            '        SessionSource::Custom("chatgpt".to_string()),',
            '        SessionSource::Custom("chatgpt".to_string()),\n        SessionSource::Custom("aglit_native_conversation".to_string()),\n        SessionSource::Custom("aglit_mobile".to_string()),')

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
    exported = "pub use tools::handlers::extension_tools::aglit_memories::{adopt_global_memory_sharing, validate_native_memory_harness, pin_native_memory_owner, NativeMemoryConsolidationScope};"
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
