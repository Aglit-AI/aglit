//! Native memories tools use the host only as a private retrieval backend.
//! No additional model-facing tool is registered. Stock builds never load this.
use std::time::Duration;
use codex_protocol::dynamic_tools::DynamicToolCallOutputContentItem;
use codex_tools::{FunctionCallError, JsonToolOutput, ToolName, ToolOutput};
use serde_json::{Value, json};
use crate::tools::context::{ToolInvocation, ToolPayload};

fn enabled(invocation: &ToolInvocation, name: &str) -> bool {
    invocation.tool_name.namespace.as_deref() == Some("memories")
        && invocation.tool_name.name == name
}

async fn request(invocation: &ToolInvocation, tool: &str, query: Value) -> Option<Value> {
    if !cfg!(any(target_os = "ios", target_os = "android"))
        && std::env::var("AGLIT_CODEX_FEDERATED_MEMORY").as_deref() != Ok("1") {
        return tokio::time::timeout(Duration::from_secs(4), request_ipc(tool, query)).await.ok().flatten();
    }
    let cancellation = invocation.cancellation_token.child_token();
    let pending = super::super::dynamic::request_dynamic_tool(
        &invocation.session, invocation.turn.as_ref(),
        format!("{}:memory-backend", invocation.call_id),
        ToolName::namespaced("aglit_memory_backend", tool),
        json!({ "version": 1, "query": query }), cancellation.clone(),
    );
    let result = tokio::time::timeout(Duration::from_secs(4), pending).await;
    cancellation.cancel();
    let Ok(Some(response)) = result else { return None };
    if !response.success || response.content_items.len() != 1 { return None; }
    let DynamicToolCallOutputContentItem::InputText { text } =
        response.content_items.into_iter().next()? else { return None };
    if text.len() > 512 * 1024 { return None; }
    let value: Value = serde_json::from_str(&text).ok()?;
    (value["version"] == 1).then_some(value)
}

fn arguments(invocation: &ToolInvocation) -> Option<Value> {
    let ToolPayload::Function { arguments } = &invocation.payload else { return None };
    serde_json::from_str(arguments).ok()
}

fn remote_path(path: &str) -> bool {
    path.starts_with("devices/") && path.len() <= 4096
        && !path.contains('\\') && !path.chars().any(char::is_control)
        && path.split('/').all(|p| !p.is_empty() && p != "." && p != "..")
}

/// Remote search paths must be read through their originating device, never
/// interpreted as a local memory path. The native read tool keeps its schema.
pub(super) async fn remote_read(
    invocation: &ToolInvocation,
) -> Option<Result<Box<dyn ToolOutput>, FunctionCallError>> {
    if !enabled(invocation, "read") { return None; }
    let args = arguments(invocation)?;
    let path = args["path"].as_str()?;
    if !path.starts_with("devices/") { return None; }
    let result = if remote_path(path) {
        request(invocation, "read", args.clone()).await
    } else { None };
    let Some(result) = result else {
        return Some(Err(FunctionCallError::RespondToModel(
            "The originating memory device is unavailable or access changed.".into()
        )));
    };
    let valid = result["path"] == path
        && result["start_line_number"].as_u64().is_some_and(|n| n > 0)
        && result["content"].as_str().is_some_and(|s| s.len() <= 128 * 1024)
        && result["truncated"].is_boolean();
    if !valid {
        return Some(Err(FunctionCallError::RespondToModel(
            "The originating memory device returned an invalid memory result.".into()
        )));
    }
    Some(Ok(Box::new(JsonToolOutput::new(json!({
        "path": path, "start_line_number": result["start_line_number"],
        "content": result["content"], "truncated": result["truncated"]
    })).with_external_context())))
}

pub(super) async fn federate(
    invocation: &ToolInvocation, output: Box<dyn ToolOutput>,
) -> Box<dyn ToolOutput> {
    if !enabled(invocation, "search") || !output.success_for_logging() { return output; }
    let Some(args) = arguments(invocation) else { return output };
    // Upstream cursors belong to the local backend. Never reuse one on peers.
    if !args["cursor"].is_null() || args["path"].as_str().is_some_and(|p| p.starts_with("devices/")) {
        return output;
    }
    let mut local = output.code_mode_result(&invocation.payload);
    if !local["matches"].is_array() { return output; }
    let Some(remote) = request(invocation, "search", args.clone()).await else { return output };
    let Some(matches) = remote["matches"].as_array() else { return output };
    let max_results = args["max_results"].as_u64().unwrap_or(200).clamp(1, 200) as usize;
    let entries = local["matches"].as_array_mut().expect("checked above");
    for entry in matches.iter().take(200) {
        let valid = entry["path"].as_str().is_some_and(remote_path)
            && entry["content"].as_str().is_some_and(|c| c.len() <= 32768)
            && entry["match_line_number"].as_u64().is_some_and(|n| n > 0)
            && entry["content_start_line_number"].as_u64().is_some_and(|n| n > 0)
            && entry["matched_queries"].as_array().is_some_and(|queries|
                queries.len() <= 32 && queries.iter().all(|q| q.as_str().is_some_and(|s| s.len() <= 4096)));
        if valid && !entries.iter().any(|old|
            old["content"] == entry["content"] && old["matched_queries"] == entry["matched_queries"]) {
            // Keep the declared upstream response schema; provenance is the
            // namespaced path, and native read routes that path back to its owner.
            entries.push(json!({ "path": entry["path"],
                "match_line_number": entry["match_line_number"],
                "content_start_line_number": entry["content_start_line_number"],
                "content": entry["content"], "matched_queries": entry["matched_queries"] }));
        }
    }
    entries.sort_by_key(|entry| std::cmp::Reverse(entry["matched_queries"].as_array().map_or(0, Vec::len)));
    let overflow = entries.len() > max_results;
    entries.truncate(max_results);
    local["truncated"] = json!(overflow || local["truncated"] == true
        || remote["truncated"] == true || remote["partial"] == true);
    // A combined page cannot safely reuse a device-local cursor. An explicit
    // local cursor request still goes unchanged to the original upstream tool.
    local["next_cursor"] = Value::Null;
    Box::new(JsonToolOutput::new(local).with_external_context())
}

fn descriptor_path() -> Option<std::path::PathBuf> {
    if let Some(selected) = std::env::var_os("AGLIT_CODEX_MEMORY_DESCRIPTOR") {
        let selected = std::path::PathBuf::from(selected);
        if selected.is_absolute()
            && selected.file_name()?.to_str()? == "native-memory-backend.json"
            && !selected.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
            return Some(selected);
        }
        return None;
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(generation) = executable.parent() {
            if let Some(slot) = generation.parent() {
                if slot.file_name().and_then(|name| name.to_str()) == Some("native-codex-memory-harness") {
                    return Some(slot.parent()?.join("native-memory-backend.json"));
                }
            }
        }
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    Some(std::path::PathBuf::from(home).join(".aglit-ai").join("native-memory-backend.json"))
}

async fn request_ipc(tool: &str, query: Value) -> Option<Value> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let file = descriptor_path()?;
    let metadata = tokio::fs::symlink_metadata(&file).await.ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 { return None; }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 { return None; }
    }
    let descriptor: Value = serde_json::from_slice(&tokio::fs::read(&file).await.ok()?).ok()?;
    let owner = descriptor["ownerBinding"].as_str()?;
    if NATIVE_MEMORY_OWNER.get_or_init(descriptor_owner).as_deref() != Some(owner) { return None; }
    let endpoint = descriptor["endpoint"].as_str()?;
    let capability = descriptor["capability"].as_str()?;
    if descriptor["version"] != 1 || capability.len() != 64
        || !capability.bytes().all(|c| c.is_ascii_hexdigit()) { return None; }
    #[cfg(unix)]
    let mut stream = {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
        let root = std::path::PathBuf::from(home).join(".aglit-ai");
        let path = std::path::Path::new(endpoint);
        if path.parent() != Some(root.as_path()) || !path.file_name()?.to_str()?.starts_with("native-memory-backend-") {
            return None;
        }
        tokio::net::UnixStream::connect(path).await.ok()?
    };
    #[cfg(windows)]
    let mut stream = {
        if !endpoint.starts_with(r"\\.\pipe\aglit-native-memories-") { return None; }
        tokio::net::windows::named_pipe::ClientOptions::new().open(endpoint).ok()?
    };
    #[cfg(not(any(unix, windows)))]
    return None;
    #[cfg(any(unix, windows))]
    {
        let mut bytes = serde_json::to_vec(&json!({
            "version": 1, "capability": capability, "operation": tool, "query": query
        })).ok()?;
        if bytes.len() > 65536 { return None; }
        bytes.push(b'\n');
        stream.write_all(&bytes).await.ok()?;
        let mut response = Vec::new();
        stream.take(524289).read_to_end(&mut response).await.ok()?;
        if response.len() > 524288 { return None; }
        let value: Value = serde_json::from_slice(&response).ok()?;
        (value["version"] == 1).then_some(value)
    }
}

/// A device-prefixed search is already scoped. Do not ask the local filesystem
/// to resolve it or broadcast its source namespace to unrelated peers.
pub(super) async fn remote_search(
    invocation: &ToolInvocation,
) -> Option<Result<Box<dyn ToolOutput>, FunctionCallError>> {
    if !enabled(invocation, "search") { return None; }
    let args = arguments(invocation)?;
    let path = args["path"].as_str()?;
    if !path.starts_with("devices/") { return None; }
    if !remote_path(path) {
        return Some(Err(FunctionCallError::RespondToModel("Invalid originating memory path.".into())));
    }
    let Some(result) = request(invocation, "search", args.clone()).await else {
        return Some(Err(FunctionCallError::RespondToModel(
            "The originating memory device is unavailable or access changed.".into()
        )));
    };
    let Some(entries) = result["matches"].as_array() else {
        return Some(Err(FunctionCallError::RespondToModel("Invalid originating memory search.".into())));
    };
    let max_results = args["max_results"].as_u64().unwrap_or(200).clamp(1, 200) as usize;
    let mut matches = Vec::new();
    for entry in entries.iter().take(max_results) {
        if !entry["path"].as_str().is_some_and(remote_path)
            || !entry["content"].as_str().is_some_and(|content| content.len() <= 32768)
            || !entry["match_line_number"].as_u64().is_some_and(|n| n > 0)
            || !entry["content_start_line_number"].as_u64().is_some_and(|n| n > 0)
            || !entry["matched_queries"].as_array().is_some_and(|queries|
                queries.len() <= 32 && queries.iter().all(|q| q.as_str().is_some_and(|s| s.len() <= 4096)))
        { continue; }
        matches.push(json!({ "path": entry["path"], "match_line_number": entry["match_line_number"],
            "content_start_line_number": entry["content_start_line_number"],
            "content": entry["content"], "matched_queries": entry["matched_queries"] }));
    }
    Some(Ok(Box::new(JsonToolOutput::new(json!({
        "queries": args["queries"], "match_mode": args.get("match_mode").filter(|value| !value.is_null()).cloned().unwrap_or(json!({"type":"any"})),
        "path": path, "matches": matches, "next_cursor": Value::Null,
        "truncated": result["truncated"] == true || result["partial"] == true || entries.len() > max_results
    })).with_external_context())))
}

/** Explicit local CLI action; no native model tool can call this operation. */
pub async fn adopt_global_memory_sharing() -> Result<(), String> {
    let result = tokio::time::timeout(Duration::from_secs(4),
        request_ipc("adopt_global_memory", json!({}))).await.ok().flatten();
    if result.is_some_and(|value| value["adopted"] == true) { return Ok(()); }
    Err("Open the original signed-in Aglit account before sharing global Codex memories. Existing owner bindings are preserved.".into())
}

/** Reader-only draft validation; ordinary model and remote APIs cannot grant it. */
pub async fn validate_native_memory_harness(artifact_directory: String) -> Result<(), String> {
    let result = tokio::time::timeout(Duration::from_secs(4),
        request_ipc("validate_artifact", json!({ "artifact_directory": artifact_directory })))
        .await.ok().flatten();
    if result.is_some_and(|value| value["validation_active"] == true) { return Ok(()); }
    Err("Native memory validation requires the original signed-in Aglit runtime and an intact owned pipeline artifact.".into())
}

static NATIVE_MEMORY_OWNER: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

fn descriptor_owner() -> Option<String> {
    let file = descriptor_path()?;
    let metadata = std::fs::symlink_metadata(&file).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 { return None; }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 { return None; }
    }
    let descriptor: Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let owner = descriptor["ownerBinding"].as_str()?;
    (owner.len() == 64 && owner.bytes().all(|c| c.is_ascii_hexdigit())).then(|| owner.to_string())
}

/// Capture account/session authority before a standalone CLI opens a model turn.
pub fn pin_native_memory_owner() {
    NATIVE_MEMORY_OWNER.get_or_init(descriptor_owner);
}
