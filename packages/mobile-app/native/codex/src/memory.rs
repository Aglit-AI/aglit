//! Read-only access to the original mobile account's native memory backend.
use std::{ffi::{CStr, c_char}, path::{Path, PathBuf}, time::Duration};
use serde_json::{Value, json};
use super::{Callback, emit};

const ROOTS: [&str; 2] = ["memories", "memories_v2"];
const MAX_REQUEST: usize = 128 * 1024;
const MAX_RESPONSE: usize = 512 * 1024;
const MAX_SNAPSHOT_RESPONSE: usize = 16 * 1024 * 1024;

fn admitted_home(home: &Path) -> bool {
    let Some(namespace) = home.parent() else { return false };
    let Some(name) = namespace.file_name().and_then(|name| name.to_str()) else { return false };
    home.is_absolute() && home.file_name().is_some_and(|name| name == "codex")
        && name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        && namespace.parent().and_then(Path::file_name).is_some_and(|name| name == "OnDeviceCodex")
        && home.canonicalize().is_ok_and(|resolved| resolved == home)
}

fn memory_path(path: &str) -> Option<(&'static str, &str)> {
    ROOTS.into_iter().find_map(|root| {
        if path == root { Some((root, "")) }
        else { path.strip_prefix(root).and_then(|suffix| suffix.strip_prefix('/')).map(|suffix| (root, suffix)) }
    })
}

fn present_root(home: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let root = home.join(name);
    match std::fs::symlink_metadata(&root) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(Some(root)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err("Native memory root unavailable".into()),
    }
}

async fn dispatch(home: PathBuf, operation: &str, query: Value) -> Result<Value, String> {
    if !query.is_object() { return Err("Invalid native memory query".into()); }
    if operation == "snapshot" {
        if query.as_object().is_none_or(|fields| !fields.is_empty()) {
            return Err("Invalid native memory snapshot".into());
        }
        let mut captured = None;
        for _ in 0..2 {
        let mut documents = Vec::new();
        let mut total = 0usize;
        let mut present = false;
        for name in ROOTS {
            let Some(root) = present_root(&home, name)? else { continue };
            present = true;
            let result = codex_memories_extension::aglit_backend::dispatch(root, "snapshot", json!({})).await?;
            if result["complete"] != true { return Err("Incomplete native memory snapshot".into()); }
            let entries = result["documents"].as_array().ok_or("Invalid native memory snapshot")?;
            for entry in entries {
                let path = entry["path"].as_str().ok_or("Invalid native memory document")?;
                let content = entry["content"].as_str().ok_or("Invalid native memory document")?;
                total = total.checked_add(content.len()).ok_or("Native memory snapshot exceeded limit")?;
                if content.len() > 128 * 1024 || documents.len() >= 256 || total > 2 * 1024 * 1024 {
                    return Err("Native memory snapshot exceeded limit".into());
                }
                documents.push(json!({"path":format!("{name}/{path}"),"content":content}));
            }
        }
        if !present { return Err("Native memory roots are unavailable".into()); }
        if captured.as_ref().is_some_and(|previous| previous != &documents) {
            return Err("Native memory changed during snapshot".into());
        }
        captured = Some(documents);
        }
        return Ok(json!({"complete":true,"documents":captured.unwrap_or_default()}));
    }

    if operation == "read" {
        let path = query["path"].as_str().ok_or("Native memory path required")?;
        let (name, relative) = memory_path(path).ok_or("Original native memory path required")?;
        if relative.is_empty() { return Err("Native memory file required".into()); }
        let root = present_root(&home, name)?.ok_or("Native memory unavailable")?;
        let mut scoped = query.clone();
        scoped["path"] = json!(relative);
        let mut result = codex_memories_extension::aglit_backend::dispatch(root, "read", scoped).await?;
        result["path"] = json!(path);
        return Ok(result);
    }
    if operation != "search" { return Err("Unsupported native memory operation".into()); }
    let scoped_path = query.get("path").and_then(Value::as_str).and_then(memory_path);
    let maximum = query["max_results"].as_u64().unwrap_or(200).clamp(1, 200) as usize;
    let mut merged = json!({"queries":query["queries"],
        "match_mode":query.get("match_mode").filter(|value| !value.is_null()).cloned().unwrap_or(json!({"type":"any"})),
        "path":query.get("path").cloned().unwrap_or(Value::Null),
        "matches":[],"next_cursor":null,"truncated":false});
    let mut matches = Vec::new();
    let mut truncated = false;
    let mut bytes = merged.to_string().len() + 1024;
    for name in ROOTS {
        if scoped_path.is_some_and(|(selected, _)| selected != name) { continue; }
        let Some(root) = present_root(&home, name)? else { continue };
        let mut scoped = query.clone();
        if let Some((_, relative)) = scoped_path {
            scoped["path"] = if relative.is_empty() { Value::Null } else { json!(relative) };
        }
        let result = codex_memories_extension::aglit_backend::dispatch(root, "search", scoped).await?;
        truncated |= result["truncated"] == true;
        let entries = result["matches"].as_array().ok_or("Invalid native memory response")?;
        for entry in entries {
            let path = entry["path"].as_str().ok_or("Invalid native memory path")?;
            let mut entry = entry.clone();
            entry["path"] = json!(format!("{name}/{path}"));
            let size = entry.to_string().len() + 1;
            if matches.len() >= maximum || bytes + size >= MAX_RESPONSE
                || !entry["content"].as_str().is_some_and(|content| content.len() <= 32768) {
                truncated = true;
                continue;
            }
            bytes += size;
            matches.push(entry);
        }
    }
    merged["matches"] = Value::Array(matches);
    merged["truncated"] = json!(truncated);
    Ok(merged)
}

/// Synchronous on the native bridge's worker queue. The callback returns before
/// this function, so the native caller retains its reply context for this call.
pub(super) unsafe fn request(root: *const c_char, envelope: *const c_char,
    callback: Callback, context: u64) -> i32 {
    if root.is_null() || envelope.is_null() { return -1; }
    let root = unsafe { CStr::from_ptr(root) }.to_bytes();
    let bytes = unsafe { CStr::from_ptr(envelope) }.to_bytes();
    if root.len() > 4096 || bytes.len() > MAX_REQUEST { return -1; }
    let Ok(root) = std::str::from_utf8(root) else { return -1 };
    let home = PathBuf::from(root);
    if !admitted_home(&home) { return -1; }
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else { return -1 };
    let Some(fields) = value.as_object() else { return -1 };
    if fields.len() != 3 || value["version"].as_u64() != Some(1)
        || !fields.keys().all(|key| ["version", "operation", "query"].contains(&key.as_str())) { return -1; }
    let Some(operation) = value["operation"].as_str() else { return -1 };
    if !["search", "read", "snapshot"].contains(&operation) { return -1; }
    let response = std::panic::catch_unwind(|| {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()
            .map_err(|_| "Native memory runtime unavailable".to_owned())?;
        let result = runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(if operation == "snapshot" { 10 } else { 3 }), dispatch(home, operation, value["query"].clone()))
                .await.map_err(|_| "Native memory request timed out".to_owned())?
        });
        runtime.shutdown_timeout(Duration::from_millis(100));
        result
    });
    let response = match response {
        Ok(Ok(result)) => json!({"version":1,"result":result}),
        _ => json!({"version":1,"error":"Native memories are unavailable"}),
    };
    if response.to_string().len() > if operation == "snapshot" { MAX_SNAPSHOT_RESPONSE } else { MAX_RESPONSE } {
        emit(callback, context, json!({"version":1,"error":"Native memory response exceeded its limit"}));
    } else { emit(callback, context, response); }
    0
}
