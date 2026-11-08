//! Private read-only native memory helper; no SQLite access or model-facing tool.
use std::io::{Read, Write};
use std::path::PathBuf;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope { version: u8, operation: String, query: Value }

fn main() {
    let mut args = std::env::args_os().skip(1);
    let root = args.next().filter(|s| s == "--root").and_then(|_| args.next()).map(PathBuf::from);
    let mut bytes = Vec::new();
    let parsed = if args.next().is_none() {
        std::io::stdin().take(65537).read_to_end(&mut bytes).ok()
            .filter(|_| bytes.len() <= 65536)
            .and_then(|_| serde_json::from_slice::<Envelope>(&bytes).ok().filter(|body| body.version == 1))
    } else { None };
    let response = match (root, parsed) {
        (Some(root), Some(body)) => {
            match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                Ok(runtime) => match runtime.block_on(codex_memories_extension::aglit_backend::dispatch(root, &body.operation, body.query)) {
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
