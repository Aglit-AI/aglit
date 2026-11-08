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

/// Native-only authority created by Core after checking both reserved internal
/// consolidation sources. No constructor or deserializer is exposed to clients.
#[derive(Clone, Debug)]
pub struct NativeMemoryConsolidationScope {
    root: std::path::PathBuf,
    valid: bool,
    identity: Option<(u64,u64)>,
    mutation: std::sync::Arc<std::sync::Mutex<()>>,
}
impl NativeMemoryConsolidationScope {
    pub(crate) fn new(root: std::path::PathBuf) -> Self {
        let canonical = dunce::canonicalize(&root).ok();
        let valid = root.is_absolute() && canonical.is_some()
            && root.ancestors().all(|ancestor| std::fs::symlink_metadata(ancestor)
                .is_ok_and(|metadata| metadata.is_dir() && !Self::redirect(&metadata)));
        let identity=std::fs::symlink_metadata(&root).ok().map(|metadata|Self::identity(&metadata));
        Self { root: canonical.unwrap_or(root), valid, identity,
            mutation: std::sync::Arc::new(std::sync::Mutex::new(())) }
    }
    fn identity(metadata:&std::fs::Metadata)->(u64,u64) {
        #[cfg(unix)] {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(),metadata.ino())
        }
        #[cfg(windows)] {
            use std::os::windows::fs::MetadataExt;
            (metadata.creation_time(),0)
        }
    }
    fn redirect(metadata: &std::fs::Metadata) -> bool {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0
        }
        #[cfg(not(windows))]
        { metadata.file_type().is_symlink() }
    }
    pub fn root(&self) -> &std::path::Path { &self.root }
    pub fn assert_current(&self) -> Result<(), String> {
        if !self.valid || dunce::canonicalize(&self.root).ok().as_ref() != Some(&self.root)
            || std::fs::symlink_metadata(&self.root).ok().map(|metadata|Self::identity(&metadata))!=self.identity
            || !self.root.ancestors().all(|ancestor| std::fs::symlink_metadata(ancestor)
                .is_ok_and(|metadata| metadata.is_dir() && !Self::redirect(&metadata))) {
            return Err("Original native memory workspace unavailable".into());
        }
        Ok(())
    }
    fn parts(relative: &str, file: bool) -> Result<Vec<&str>, String> {
        if relative.is_empty() || relative.len() > 1024 || relative.contains('\\')
            || relative.contains(':') || relative.chars().any(char::is_control) {
            return Err("Invalid native memory path".into());
        }
        let parts: Vec<_> = relative.split('/').collect();
        if parts.len() > 16 || parts.iter().any(|part| {
            let stem = part.split('.').next().unwrap_or_default().to_ascii_uppercase();
            part.is_empty() || part.len() > 128 || part.starts_with('.')
                || part.ends_with('.') || part.ends_with(' ')
                || part.chars().any(|c| "<>\"|?*".contains(c))
                || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
                    | "COM\u{b9}" | "COM\u{b2}" | "COM\u{b3}" | "LPT\u{b9}" | "LPT\u{b2}" | "LPT\u{b3}")
                || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && matches!(stem.as_bytes()[3], b'1'..=b'9'))
        }) || file && !relative.ends_with(".md") {
            return Err("Invalid native memory path".into());
        }
        Ok(parts)
    }
    pub fn check_path(&self, relative: Option<&str>, file: bool) -> Result<(), String> {
        self.assert_current()?;
        let Some(relative) = relative else {
            return if file { Err("Native memory document required".into()) } else { Ok(()) };
        };
        let parts = Self::parts(relative, file)?;
        let mut target = self.root.clone();
        for (index, component) in parts.iter().enumerate() {
            target.push(component);
            match std::fs::symlink_metadata(&target) {
                Ok(metadata) => {
                    if Self::redirect(&metadata) || (index + 1 < parts.len() && !metadata.is_dir())
                        || (index + 1 == parts.len() && file && !metadata.is_file())
                        || dunce::canonicalize(&target).ok().is_none_or(|actual| !actual.starts_with(&self.root)) {
                        return Err("Original native memory path unavailable".into());
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(_) => return Err("Native memory path unavailable".into()),
            }
        }
        Ok(())
    }
    pub fn read_text(&self, relative: &str) -> Result<Option<String>, String> {
        use std::io::Read;
        self.check_path(Some(relative), true)?;
        let target = self.root.join(relative);
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
        }
        let file = match options.open(&target) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("Native memory document unavailable".into()),
        };
        let metadata = file.metadata().map_err(|_| "Native memory document unavailable")?;
        if !metadata.is_file() || Self::redirect(&metadata) || metadata.len() > 128 * 1024 {
            return Err("Native memory document exceeds its budget".into());
        }
        let mut bytes = Vec::new();
        file.take(128 * 1024 + 1).read_to_end(&mut bytes).map_err(|_| "Native memory read failed")?;
        self.check_path(Some(relative), true)?;
        if bytes.len() > 128 * 1024 { return Err("Native memory document exceeds its budget".into()); }
        String::from_utf8(bytes).map(Some).map_err(|_| "Native memory document is not Markdown text".into())
    }
    pub fn write_text(&self, relative: &str, content: &str, expected: Option<&str>) -> Result<(), String> {
        use std::io::Write;
        let _guard = self.mutation.lock().map_err(|_| "Native memory workspace unavailable")?;
        if content.len() > 128 * 1024 || expected.is_some_and(|value| value.len() > 128 * 1024) {
            return Err("Native memory document exceeds its budget".into());
        }
        self.check_path(Some(relative), true)?;
        if self.read_text(relative)?.as_deref() != expected { return Err("Native memory document changed; reread it".into()); }
        let parts = Self::parts(relative, true)?;
        let mut directory = self.root.clone();
        for (index, part) in parts[..parts.len() - 1].iter().enumerate() {
            directory.push(part);
            match std::fs::create_dir(&directory) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(_) => return Err("Native memory directory unavailable".into()),
            }
            self.check_path(Some(&parts[..=index].join("/")), false)?;
        }
        let target = self.root.join(relative);
        let parent = target.parent().ok_or("Native memory directory unavailable")?;
        let mut pending = tempfile::Builder::new().prefix(".aglit-native-memory-")
            .tempfile_in(parent).map_err(|_| "Native memory write unavailable")?;
        self.check_path(Some(relative), true)?;
        pending.write_all(content.as_bytes()).map_err(|_| "Native memory write failed")?;
        pending.as_file().sync_all().map_err(|_| "Native memory write failed")?;
        self.check_path(Some(relative), true)?;
        if self.read_text(relative)?.as_deref() != expected { return Err("Native memory document changed; reread it".into()); }
        if expected.is_some() { pending.persist(&target).map_err(|_| "Native memory write failed")?; }
        else { pending.persist_noclobber(&target).map_err(|_| "Native memory document changed; reread it")?; }
        self.check_path(Some(relative), true)?;
        Ok(())
    }
    pub fn remove_text(&self, relative: &str, expected: &str) -> Result<(), String> {
        let _guard = self.mutation.lock().map_err(|_| "Native memory workspace unavailable")?;
        if expected.len() > 128 * 1024 { return Err("Native memory document exceeds its budget".into()); }
        self.check_path(Some(relative), true)?;
        if self.read_text(relative)?.as_deref() != Some(expected) { return Err("Native memory document changed; reread it".into()); }
        self.check_path(Some(relative), true)?;
        std::fs::remove_file(self.root.join(relative)).map_err(|_| "Native memory removal failed")?;
        self.assert_current()
    }
}
pub(crate) fn is_internal_memory_call(invocation: &ToolInvocation) -> bool {
    invocation.session.services.thread_extension_data.get::<NativeMemoryConsolidationScope>().is_some()
        && invocation.tool_name.namespace.as_deref() == Some("memory_workspace")
        && matches!(invocation.tool_name.name.as_str(), "list" | "read" | "search" | "write" | "remove")
}
