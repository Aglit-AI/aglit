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

def write_utf8_lf(path, text):
    # Path.write_text(newline=...) is unavailable in the native builder's Python 3.9.
    with path.open('w', encoding='utf-8', newline='\n') as stream:
        stream.write(text)

def apply(upstream: Path, repository: Path):
    release = json.loads((repository / "packages/runtime-api/provider/codex-release.json").read_text(encoding='utf-8'))
    revision = subprocess.check_output(["git", "-C", str(upstream), "rev-parse", "HEAD"], text=True).strip()
    if revision != release["revision"]:
        raise RuntimeError("Native memory patch requires the exact pinned Codex revision")
    changes = {}
    def replace(relative, before, after):
        path = upstream / relative
        text = changes.get(path, path.read_text(encoding='utf-8'))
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

    reader = (repository / "scripts/codex/native-memory-reader.rs").read_text(encoding='utf-8')
    reader_target = upstream / "codex-rs/ext/memories/src/bin/aglit-codex-memory-backend.rs"
    if reader_target.exists() and reader_target.read_text(encoding='utf-8') != reader:
        raise RuntimeError("Preserve the existing native memory reader before replacing it")
    replace("codex-rs/features/src/lib.rs",
            'id: Feature::MemoryTool,\n        key: "memories",\n        stage: Stage::Stable,\n        default_enabled: false,',
            'id: Feature::MemoryTool,\n        key: "memories",\n        stage: Stage::Stable,\n        default_enabled: true,')
    replace("codex-rs/config/src/types.rs", "            dedicated_tools: false,", "            dedicated_tools: true,")
    replace("codex-rs/ext/memories/src/tools/search.rs",
            "Search Codex memory files for substring matches, optionally normalizing separators or requiring all query substrings on the same line or within a line window.",
            "Search Codex memory files across this account's reachable devices. Device-prefixed matches can be read with memories.read. Truncated results can include an offline device. Match query substrings, optionally normalizing separators or requiring them on the same line or within a line window.")
    core_library = upstream / "codex-rs/core/src/lib.rs"
    library = changes.get(core_library, core_library.read_text(encoding='utf-8'))
    exported = "pub use tools::handlers::extension_tools::aglit_memories::{adopt_global_memory_sharing, validate_native_memory_harness, pin_native_memory_owner, NativeMemoryConsolidationScope, NativeMemoryIdlePermit};"
    if exported not in library:
        changes[core_library] = library + "\n" + exported + "\n"
    replace("codex-rs/cli/src/main.rs",
            "fn main() -> anyhow::Result<()> {\n    codex_build_info::initialize!();",
            '#[path = "aglit_memories_cli.rs"]\nmod aglit_memories_cli;\n\nfn main() -> anyhow::Result<()> {\n    if aglit_memories_cli::run()? { return Ok(()); }\n    codex_build_info::initialize!();')
    service = (repository / "scripts/codex/native-memory-service.rs").read_text(encoding='utf-8')
    service_target = upstream / "codex-rs/ext/memories/src/aglit_backend.rs"
    if service_target.exists() and service_target.read_text(encoding='utf-8') != service:
        raise RuntimeError("Preserve the existing native memory service before replacing it")
    memory_library = upstream / "codex-rs/ext/memories/src/lib.rs"
    memory_exports = changes.get(memory_library, memory_library.read_text(encoding='utf-8'))
    if "pub mod aglit_backend;" not in memory_exports:
        changes[memory_library] = memory_exports + "\npub mod aglit_backend;\n"
    cli = (repository / "scripts/codex/native-memory-cli.rs").read_text(encoding='utf-8')
    cli_target = upstream / "codex-rs/cli/src/aglit_memories_cli.rs"
    if cli_target.exists() and cli_target.read_text(encoding='utf-8') != cli:
        raise RuntimeError("Preserve the existing native memory CLI before replacing it")
    replace("codex-rs/cli/src/main.rs",
            "        .unwrap_or_else(|error| error.exit());\n    // Retain the launch target through TUI exit, even if a launcher changes selection.",
            "        .unwrap_or_else(|error| error.exit());\n    // The owned harness must not attach to an existing stock Codex daemon.\n    interactive.no_daemon = true;\n    // Retain the launch target through TUI exit, even if a launcher changes selection.")
    source = (repository / "scripts/codex/native-memory-backend.rs").read_text(encoding='utf-8')
    target = upstream / "codex-rs/core/src/tools/handlers/aglit_memories.rs"
    if target.exists() and target.read_text(encoding='utf-8') != source:
        raise RuntimeError("Preserve the existing native memory patch before replacing it")
    apply_idle_patch(upstream, repository, replace, changes)
    # All anchors are checked before the first mutation.
    for path, text in changes.items():
        write_utf8_lf(path, text)
    if not target.exists():
        write_utf8_lf(target, source)
    if not reader_target.exists():
        reader_target.parent.mkdir(parents=True, exist_ok=True)
        write_utf8_lf(reader_target, reader)
    if not service_target.exists():
        write_utf8_lf(service_target, service)
    if not cli_target.exists():
        write_utf8_lf(cli_target, cli)

def apply_idle_patch(upstream, repository, replace, changes):
    # Both startup and local idle maintenance use the same genuine pipeline.
    replace('codex-rs/memories/write/src/lib.rs', 'mod control;', 'mod aglit_idle;\npub use aglit_idle::generate_idle;\nmod control;')
    target=upstream/'codex-rs/memories/write/src/aglit_idle.rs'
    source=(repository/'scripts/codex/native-memory-idle.rs').read_text(encoding='utf-8')
    if target.exists() and target.read_text(encoding='utf-8')!=source:
        raise RuntimeError('Preserve existing native idle generation source')
    changes[target]=source
    relative='codex-rs/memories/write/src/runtime.rs'
    replace(relative,'    thread: Arc<CodexThread>,\n    thread_manager:',
        '    thread: Option<Arc<CodexThread>>,\n    idle_db: Option<codex_core::StateDbHandle>,\n    idle_source: Option<SessionSource>,\n    idle_claimed: std::sync::atomic::AtomicBool,\n    thread_manager:')
    replace(relative,'            thread,\n            thread_manager,\n            auth_manager,\n            provider,\n            session_telemetry,',
        '            thread: Some(thread),\n            idle_db: None,\n            idle_source: None,\n            idle_claimed: std::sync::atomic::AtomicBool::new(false),\n            thread_manager,\n            auth_manager,\n            provider,\n            session_telemetry,')
    replace(relative,'    pub(crate) fn thread_id(&self) -> ThreadId {', '''    pub(crate) fn new_idle(
        thread_manager: Arc<ThreadManager>, auth_manager: Arc<AuthManager>,
        db: codex_core::StateDbHandle, thread_id: ThreadId, config: &Config, source: SessionSource,
    ) -> Self {
        let provider=create_model_provider(config.model_provider.clone(),Some(Arc::clone(&auth_manager)));
        let session_telemetry=build_session_telemetry(&auth_manager,thread_id,config,source.clone(),
            config.model.as_deref().unwrap_or("unknown"),originator().value);
        Self{version:config.memories.version,thread_id,thread:None,idle_db:Some(db),idle_source:Some(source),
            idle_claimed:std::sync::atomic::AtomicBool::new(false),thread_manager,auth_manager,provider,session_telemetry}
    }
    pub(crate) fn is_idle_root(&self) -> bool {self.idle_db.is_some()}
    pub(crate) fn note_idle_claim(&self, claimed: bool) {self.idle_claimed.store(claimed,std::sync::atomic::Ordering::Release);}
    pub(crate) fn idle_root_claimed(&self) -> bool {self.idle_claimed.load(std::sync::atomic::Ordering::Acquire)}
    async fn source_snapshot(&self,config:&Config) -> (SessionSource,String,Option<String>,codex_protocol::models::PermissionProfile) {
        if let Some(thread)=&self.thread {
            let snapshot=thread.config_snapshot().await;
            (snapshot.session_source,snapshot.originator,snapshot.service_tier,snapshot.permission_profile)
        }else{(self.idle_source.clone().expect("native idle source"),originator().value,None,config.permissions.effective_permission_profile())}
    }
    pub(crate) fn thread_id(&self) -> ThreadId {''')
    replace(relative,'''        match self
            .thread
            .state_db()?
            .memories_for_version(self.version)
            .await''','''        if codex_core::NativeMemoryIdlePermit::assert_if_active().is_err() {return None;}
        let state_db=self.idle_db.clone().or_else(||self.thread.as_ref().and_then(|t|t.state_db()))?;
        match state_db.memories_for_version(self.version).await''')
    # Two real source snapshots, neither requires creating/resuming a root thread.
    path=upstream/relative
    text=changes.get(path,path.read_text(encoding='utf-8'))
    before='        let config_snapshot = self.thread.config_snapshot().await;'
    after='        let (session_source,source_originator,service_tier,permission_profile)=self.source_snapshot(config).await;'
    if before in text:
        if text.count(before)!=2:raise RuntimeError('Native idle runtime snapshot anchors changed')
        text=text.replace(before,after).replace('config_snapshot.session_source','session_source').replace('config_snapshot.originator','source_originator').replace('config_snapshot.service_tier','service_tier').replace('config_snapshot.permission_profile','permission_profile')
        changes[path]=text
    elif text.count(after)!=2:raise RuntimeError('Native idle runtime snapshots unavailable')
    # Normal startup exclusion remains exactly unchanged. Only the proven idle
    # root path calls this new exact-target claim with the real root worker ID.
    relative='codex-rs/state/src/runtime/memories.rs'
    replace(relative,'''    pub async fn claim_stage1_jobs_for_startup(
        &self,
        current_thread_id: ThreadId,
        params: Stage1StartupClaimParams<'_>,
    ) -> anyhow::Result<Vec<Stage1JobClaim>> {
        let Stage1StartupClaimParams {''','''    pub async fn claim_stage1_jobs_for_startup(
        &self, current_thread_id: ThreadId, params: Stage1StartupClaimParams<'_>,
    ) -> anyhow::Result<Vec<Stage1JobClaim>> {
        self.claim_stage1_jobs_filtered(current_thread_id,params,false).await
    }
    pub async fn claim_stage1_jobs_for_idle_root(
        &self, current_thread_id: ThreadId, params: Stage1StartupClaimParams<'_>,
    ) -> anyhow::Result<Vec<Stage1JobClaim>> {
        self.claim_stage1_jobs_filtered(current_thread_id,params,true).await
    }
    async fn claim_stage1_jobs_filtered(
        &self, current_thread_id: ThreadId, params: Stage1StartupClaimParams<'_>, idle_root: bool,
    ) -> anyhow::Result<Vec<Stage1JobClaim>> {
        let Stage1StartupClaimParams {''')
    replace(relative,'            .push(" AND threads.id != ")',
        '            .push(if idle_root {" AND threads.id = "}else{" AND threads.id != "})')
    relative='codex-rs/memories/write/src/phase1.rs'
    replace(relative,'    match state_db\n        .claim_stage1_jobs_for_startup(',
        '    let claim_params = (')
    replace(relative,'''                lease_seconds: crate::stage_one::JOB_LEASE_SECONDS,
            },
        )
        .await
    {
        Ok(claims) => Some(claims),''','''                lease_seconds: crate::stage_one::JOB_LEASE_SECONDS,
            },
        );
    let result=if context.is_idle_root() {
        state_db.claim_stage1_jobs_for_idle_root(claim_params.0,claim_params.1).await
    }else{state_db.claim_stage1_jobs_for_startup(claim_params.0,claim_params.1).await};
    match result {
        Ok(claims) => {context.note_idle_claim(!claims.is_empty());Some(claims)},''')
    # All result persistence reopens through memory_store(), which checks the
    # original permit, owner and complete rollout bytes after inference.
    relative='codex-rs/memories/write/src/phase2.rs'
    replace(relative,'    // 2. Ensure the memories root has a git baseline repository.',
        '    if codex_core::NativeMemoryIdlePermit::assert_if_active().is_err(){return;}\n    // 2. Ensure the memories root has a git baseline repository.')
    replace(relative,'    // 5. Sync the current inputs into the memory workspace.',
        '    if codex_core::NativeMemoryIdlePermit::assert_if_active().is_err(){return;}\n    // 5. Sync the current inputs into the memory workspace.')
    replace('codex-rs/memories/write/src/phase2.rs',
        '    ) -> bool {\n        context.counter(MEMORY_PHASE_TWO_JOBS,',
        '    ) -> bool {\n        if codex_core::NativeMemoryIdlePermit::assert_if_active().is_err(){return false;}\n        context.counter(MEMORY_PHASE_TWO_JOBS,')
    relative='codex-rs/memories/write/src/storage.rs'
    path=upstream/relative
    text=changes.get(path,path.read_text(encoding='utf-8'))
    guard='codex_core::NativeMemoryIdlePermit::assert_if_active().map_err(std::io::Error::other)?;'
    for before in ['    ensure_layout(root).await?;',
        '        return tokio::fs::write(raw_memories_file(root), body).await;',
        '    tokio::fs::write(raw_memories_file(root), body).await',
        '    tokio::fs::write(path, body).await']:
        after='    '+guard+'\n'+before
        if after not in text:
            if before not in text:raise RuntimeError('Native idle storage guard anchor changed')
            text=text.replace(before,after)
    before='        if !keep.contains(stem)'
    after='        '+guard+'\n'+before
    if after not in text:
        if text.count(before)!=1:raise RuntimeError('Native idle prune anchor changed')
        text=text.replace(before,after)
    changes[path]=text
    relative='codex-rs/memories/write/src/phase2.rs'
    replace(relative,'    agent::handle(\n        Arc::clone(&context),',
        '    let completion=agent::handle(\n        Arc::clone(&context),')
    replace(relative,'    // 10. Emit dispatch metrics.',
        '    if context.is_idle_root(){let _=completion.await;}\n    // 10. Emit dispatch metrics.')
    replace(relative,'        phase_two_e2e_timer: Option<codex_otel::Timer>,\n    ) {\n        tokio::spawn(async move {',
        '        phase_two_e2e_timer: Option<codex_otel::Timer>,\n    ) -> tokio::task::JoinHandle<()> {\n        tokio::spawn(async move {')
    replace(relative,'        });\n    }\n\n    async fn loop_agent(',
        '        })\n    }\n\n    async fn loop_agent(')
    replace(relative,'                if still_owns_lock {',
        '                if still_owns_lock && codex_core::NativeMemoryIdlePermit::assert_if_active().is_ok() {')
    # Local native administrator method. No model tool, CABI or peer route.
    relative='codex-rs/app-server-protocol/src/protocol/v2/memory.rs'
    path=upstream/relative
    text=changes.get(path,path.read_text(encoding='utf-8'))
    addition='''
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, JsonSchema, TS)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
#[ts(export_to="v2/")]
pub struct MemoryGenerateIdleParams {pub thread_id:String,pub completed_watermark:String}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, JsonSchema, TS)]
#[serde(rename_all="camelCase")]
#[ts(export_to="v2/")]
pub struct MemoryGenerateIdleResponse {pub claimed:bool}
'''
    if addition not in text:changes[path]=text+addition
    replace('codex-rs/app-server-protocol/src/protocol/common.rs',
        '    #[experimental("memory/status")]\n    MemoryStatus',
        '    MemoryGenerateIdle => "memory/generateIdle" {\n        params: v2::MemoryGenerateIdleParams,\n        serialization: global("memory"),\n        response: v2::MemoryGenerateIdleResponse,\n    },\n    #[experimental("memory/status")]\n    MemoryStatus')
    replace('codex-rs/app-server/src/message_processor.rs',
        '            ClientRequest::MemoryStatus { params, .. } => {',
        '            ClientRequest::MemoryGenerateIdle { params, .. } => {\n                self.thread_processor.memory_generate_idle(params).await\n            }\n            ClientRequest::MemoryStatus { params, .. } => {')
    relative='codex-rs/app-server/src/request_processors/memory_status.rs'
    replace(relative,'impl ThreadRequestProcessor {','''impl ThreadRequestProcessor {
    pub(crate) async fn memory_generate_idle(&self,params:codex_app_server_protocol::MemoryGenerateIdleParams)
        -> Result<Option<ClientResponsePayload>,JSONRPCErrorError> {
        let thread_id=codex_protocol::ThreadId::from_string(&params.thread_id)
            .map_err(|_|invalid_params("Original native thread ID required"))?;
        let db=self.state_db.clone().ok_or_else(||internal_error("Original native state unavailable"))?;
        let claimed=codex_memories_write::generate_idle(Arc::clone(&self.thread_manager),Arc::clone(&self.auth_manager),
            db,Arc::clone(&self.config),thread_id,&params.completed_watermark,
            self.config.permissions.effective_permission_profile()).await
            .map_err(|_|invalid_params("Original completed native thread is not eligible for idle memory generation"))?;
        Ok(Some(codex_app_server_protocol::MemoryGenerateIdleResponse{claimed}.into()))
    }
''')


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--upstream", type=Path, required=True)
    options = parser.parse_args()
    apply(options.upstream.resolve(), Path(__file__).resolve().parents[2])
