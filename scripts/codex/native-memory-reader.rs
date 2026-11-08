//! Private read-only host service. The authenticated host chooses the root.
//! This is not a model-facing tool and never opens SQLite or writes memories.
use std::io::{Read, Write};
use std::path::PathBuf;
use codex_memories_extension::backend::{MemoriesBackend, ReadMemoryRequest, SearchMatchMode, SearchMemoriesRequest};
use codex_memories_extension::local::LocalMemoriesBackend;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope { version: u8, operation: String, query: Value }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    queries: Vec<String>, match_mode: Option<SearchMatchMode>, path: Option<String>,
    cursor: Option<String>, context_lines: Option<usize>, case_sensitive: Option<bool>,
    normalized: Option<bool>, max_results: Option<usize>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadArgs { path: String, line_offset: Option<usize>, max_lines: Option<usize>, max_tokens: Option<usize> }

async fn run(root: PathBuf, body: Envelope) -> Result<Value, String> {
    if body.version != 1 || !root.is_absolute() { return Err("Unsupported native memory request".into()); }
    let metadata = tokio::fs::symlink_metadata(&root).await.map_err(|_| "Memory root unavailable")?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() { return Err("Memory root unavailable".into()); }
    let backend = LocalMemoriesBackend::from_memory_root(root);
    match body.operation.as_str() {
        "search" => {
            let args: Search = serde_json::from_value(body.query).map_err(|_| "Invalid memory search")?;
            if args.queries.is_empty() || args.queries.len() > 32
                || args.queries.iter().any(|q| q.trim().is_empty() || q.len() > 4096)
                || args.cursor.is_some() || args.context_lines.unwrap_or(0) > 100 {
                return Err("Invalid memory search".into());
            }
            let result = backend.search(SearchMemoriesRequest {
                queries: args.queries, match_mode: args.match_mode.unwrap_or(SearchMatchMode::Any),
                path: args.path, cursor: None, context_lines: args.context_lines.unwrap_or(0),
                case_sensitive: args.case_sensitive.unwrap_or(true), normalized: args.normalized.unwrap_or(false),
                max_results: args.max_results.unwrap_or(200).clamp(1, 200),
            }).await.map_err(|_| "Native memory search failed")?;
            serde_json::to_value(result).map_err(|_| "Native memory response failed".into())
        }
        "read" => {
            let args: ReadArgs = serde_json::from_value(body.query).map_err(|_| "Invalid memory read")?;
            let result = backend.read(ReadMemoryRequest {
                path: args.path, line_offset: args.line_offset.unwrap_or(1),
                max_lines: args.max_lines.map(|n| n.clamp(1, 10000)),
                max_tokens: args.max_tokens.unwrap_or(20000).clamp(1, 20000),
            }).await.map_err(|_| "Native memory read failed")?;
            serde_json::to_value(result).map_err(|_| "Native memory response failed".into())
        }
        _ => Err("Unsupported native memory operation".into()),
    }
}
fn main() {
    let mut args = std::env::args_os().skip(1);
    let root = args.next().filter(|s| s == "--root").and_then(|_| args.next()).map(PathBuf::from);
    let mut bytes = Vec::new();
    let parsed = if args.next().is_none() {
        std::io::stdin().take(65537).read_to_end(&mut bytes).ok()
            .filter(|_| bytes.len() <= 65536)
            .and_then(|_| serde_json::from_slice::<Envelope>(&bytes).ok())
    } else { None };
    let response = match (root, parsed) {
        (Some(root), Some(body)) => {
            match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                Ok(runtime) => match runtime.block_on(run(root, body)) {
                    Ok(result) => json!({ "version": 1, "result": result }),
                    Err(_) => json!({ "version": 1, "error": "Native memory retrieval failed" }),
                },
                Err(_) => json!({ "version": 1, "error": "Native memory runtime unavailable" }),
            }
        },
        _ => json!({ "version": 1, "error": "Invalid native memory request" }),
    };
    // Stdout contains only this private backend response; no prompts or tokens.
    if let Ok(text) = serde_json::to_vec(&response) {
        let _ = std::io::stdout().write_all(&text);
    }
}
