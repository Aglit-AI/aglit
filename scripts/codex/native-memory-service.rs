//! Read-only native memory retrieval shared by desktop and the mobile C bridge.
use std::path::PathBuf;
use crate::backend::{ListMemoriesRequest, MemoryEntryType, MemoriesBackend, ReadMemoryRequest, SearchMatchMode, SearchMemoriesRequest};
use crate::local::LocalMemoriesBackend;
use serde::{Deserialize, Serialize};
use serde_json::Value;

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

pub async fn dispatch(root: PathBuf, operation: &str, query: Value) -> Result<Value, String> {
    if !root.is_absolute() { return Err("Unsupported native memory request".into()); }
    let metadata = tokio::fs::symlink_metadata(&root).await.map_err(|_| "Memory root unavailable")?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() { return Err("Memory root unavailable".into()); }
    let backend = LocalMemoriesBackend::from_memory_root(root.clone());
    if operation == "snapshot" {
        if query.as_object().is_none_or(|value| !value.is_empty()) {
            return Err("Invalid native memory snapshot request".into());
        }
        let first = capture_snapshot(&backend, &root).await?;
        let second = capture_snapshot(&backend, &root).await?;
        if first != second { return Err("Native memory changed during snapshot capture".into()); }
        return serde_json::to_value(serde_json::json!({
            "complete": true, "documents": second
        })).map_err(|_| "Native memory snapshot response failed".into());
    }
    match operation {
        "search" => {
            let args: Search = serde_json::from_value(query).map_err(|_| "Invalid memory search")?;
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
            let args: ReadArgs = serde_json::from_value(query).map_err(|_| "Invalid memory read")?;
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

#[derive(Debug, PartialEq, Eq, Serialize)]
struct SnapshotDocument {
    path: String,
    content: String,
}

/// List/read only the existing native memory namespace. A rejected, oversized
/// or changing capture never produces a complete snapshot or deletion manifest.
async fn capture_snapshot(
    backend: &LocalMemoriesBackend,
    root: &std::path::Path,
) -> Result<Vec<SnapshotDocument>, String> {
    let mut directories = vec![None::<String>];
    let mut visited = std::collections::HashSet::new();
    let mut documents = Vec::new();
    let mut entries_seen = 0usize;
    let mut pages_seen = 0usize;
    let mut bytes = 0usize;
    while let Some(directory) = directories.pop() {
        if !visited.insert(directory.clone()) || visited.len() > 64 {
            return Err("Native memory snapshot directory budget exceeded".into());
        }
        let mut cursor = None;
        loop {
            pages_seen += 1;
            if pages_seen > 128 { return Err("Native memory snapshot page budget exceeded".into()); }
            let listed = backend.list(ListMemoriesRequest {
                path: directory.clone(), cursor: cursor.clone(), max_results: 200,
            }).await.map_err(|_| "Native memory snapshot inventory failed")?;
            for entry in listed.entries {
                entries_seen += 1;
                if entries_seen > 1024 { return Err("Native memory snapshot inventory budget exceeded".into()); }
                match entry.entry_type {
                    MemoryEntryType::Directory => directories.push(Some(entry.path)),
                    MemoryEntryType::File => {
                        if !entry.path.to_ascii_lowercase().ends_with(".md") { continue; }
                        if documents.len() >= 256 { return Err("Native memory snapshot document budget exceeded".into()); }
                        let file = root.join(&entry.path);
                        let before = tokio::fs::symlink_metadata(&file).await.map_err(|_| "Native memory snapshot file unavailable")?;
                        if !before.is_file() || before.file_type().is_symlink() || before.len() > 128 * 1024 {
                            return Err("Native memory snapshot file denied".into());
                        }
                        let document = backend.read(ReadMemoryRequest {
                            path: entry.path.clone(), line_offset: 1, max_lines: None,
                            // A fixed bound at least as large as the maximum
                            // UTF-8 file bytes prevents partial/token-marked copies.
                            max_tokens: 128 * 1024,
                        }).await.map_err(|_| "Native memory snapshot read failed")?;
                        let after = tokio::fs::symlink_metadata(&file).await.map_err(|_| "Native memory snapshot changed")?;
                        if document.truncated || document.content.len() as u64 != before.len()
                            || !after.is_file() || after.file_type().is_symlink()
                            || before.len() != after.len() || before.modified().ok() != after.modified().ok() {
                            return Err("Native memory snapshot changed or is incomplete".into());
                        }
                        bytes += document.content.len();
                        if bytes > 2 * 1024 * 1024 { return Err("Native memory snapshot byte budget exceeded".into()); }
                        documents.push(SnapshotDocument { path: entry.path, content: document.content });
                    }
                }
            }
            if listed.truncated && listed.next_cursor.is_none() {
                return Err("Native memory snapshot inventory incomplete".into());
            }
            if listed.next_cursor.is_none() { break; }
            if listed.next_cursor == cursor { return Err("Native memory snapshot cursor repeated".into()); }
            cursor = listed.next_cursor;
        }
    }
    documents.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(documents)
}

/// Internal native consolidation tools. This factory requires Core's
/// unforgeable scope; the readonly host/C ABI dispatcher never reaches it.
pub fn consolidation_tools(scope: codex_core::NativeMemoryConsolidationScope)
    -> Vec<std::sync::Arc<dyn for<'call> codex_extension_api::ToolExecutor<codex_extension_api::ToolCall<'call>>>> {
    use codex_extension_api::ToolExecutor;
    let backend = LocalMemoriesBackend::from_memory_root(scope.root().to_path_buf());
    let mut tools: Vec<std::sync::Arc<dyn for<'call> ToolExecutor<codex_extension_api::ToolCall<'call>>>> =
        crate::tools::memory_tools(backend, None).into_iter()
            .filter(|tool| matches!(tool.tool_name().name.as_str(), "list" | "search"))
            .map(|native| std::sync::Arc::new(WorkspaceTool {
                name: native.tool_name().name.clone(), scope: scope.clone(), native: Some(native),
            }) as std::sync::Arc<dyn for<'call> ToolExecutor<codex_extension_api::ToolCall<'call>>>).collect();
    for name in ["read", "write", "remove"] {
        tools.push(std::sync::Arc::new(WorkspaceTool { name:name.into(), scope:scope.clone(), native:None }));
    }
    tools
}
fn workspace_error<E>(_: E) -> codex_extension_api::FunctionCallError {
    codex_extension_api::FunctionCallError::RespondToModel(
        "Native memory workspace operation unavailable or changed; reread the document.".into())
}
#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct WorkspaceRead { #[schemars(length(min=1,max=1024))] path: String }
#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct WorkspaceWrite {
    /// Relative Markdown path within this native memory workspace.
    #[schemars(length(min=1,max=1024))]
    path: String,
    /// Complete new Markdown text, at most 128 KiB.
    #[schemars(length(max=131072))]
    content: String,
    /// Exact complete previous text from read, or null only to create a new file.
    #[schemars(length(max=131072))]
    expected_text: Option<String>,
}
#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct WorkspaceRemove {
    #[schemars(length(min=1,max=1024))]
    path: String,
    /// Exact complete previous text; a changed file is never deleted.
    #[schemars(length(max=131072))]
    expected_text: String,
}
struct WorkspaceTool {
    name: String,
    scope: codex_core::NativeMemoryConsolidationScope,
    native: Option<std::sync::Arc<dyn for<'call> codex_extension_api::ToolExecutor<codex_extension_api::ToolCall<'call>>>>,
}
impl<'call> codex_extension_api::ToolExecutor<codex_extension_api::ToolCall<'call>> for WorkspaceTool {
    fn tool_name(&self) -> codex_extension_api::ToolName {
        codex_extension_api::ToolName::namespaced("memory_workspace", self.name.clone())
    }
    fn spec(&self) -> codex_extension_api::ToolSpec {
        use codex_extension_api::ToolSpec;
        let mut spec = if let Some(native) = &self.native { native.spec() }
            else if self.name == "read" {
                crate::tools::memory_function_tool::<WorkspaceRead,Value>("read",
                    "Read one complete Markdown file (at most 128 KiB) from this internal native memory workspace. Use its exact content as expected_text for write or remove.")
            } else if self.name == "write" {
                crate::tools::memory_function_tool::<WorkspaceWrite,Value>("write",
                    "Atomically create or replace one Markdown file in this internal native memory workspace. Read the entire existing file first and pass its exact expected_text; use null only for a new file. No shell, root override or other filesystem access.")
            } else {
                crate::tools::memory_function_tool::<WorkspaceRemove,Value>("remove",
                    "Remove one existing Markdown file from this internal native memory workspace only if its complete text still equals expected_text.")
            };
        if let ToolSpec::Namespace(ref mut namespace) = spec {
            namespace.name = "memory_workspace".to_string();
            for tool in &mut namespace.tools {
                if let codex_tools::ResponsesApiNamespaceTool::Function(function) = tool {
                    if self.name=="search" {
                        function.description="Search Markdown only inside this fixed native consolidation workspace; no cross-device or general filesystem access.".into();
                    } else if self.name=="list" {
                        function.description="List this fixed native consolidation workspace. Omit path for its root; use native cursors for additional pages.".into();
                    }
                }
            }
        }
        spec
    }
    fn handle<'a>(&'a self, call: codex_extension_api::ToolCall<'call>)
        -> codex_extension_api::ToolExecutorFuture<'a> where 'call:'a {
        Box::pin(async move {
            use codex_extension_api::{FunctionCallError,JsonToolOutput};
            self.scope.assert_current().map_err(workspace_error)?;
            let arguments = call.function_arguments()?;
            if arguments.len() > 512 * 1024 {
                return Err(FunctionCallError::RespondToModel("Native memory workspace input exceeds its budget".into()));
            }
            let query:Value=serde_json::from_str(arguments).map_err(workspace_error)?;
            if let Some(native)=&self.native {
                let relative=query.get("path").and_then(Value::as_str);
                self.scope.check_path(relative,self.name=="read").map_err(workspace_error)?;
                // The genuine LocalMemoriesBackend owns read/list/search schemas,
                // cursors, pagination, line counts and Markdown rendering.
                let output=native.handle(call).await?;
                self.scope.assert_current().map_err(workspace_error)?;
                return Ok(output);
            }
            let scope=self.scope.clone();
            if self.name=="read" {
                let input:WorkspaceRead=serde_json::from_value(query).map_err(workspace_error)?;
                let path=input.path.clone();
                let full=tokio::task::spawn_blocking(move||scope.read_text(&path))
                    .await.map_err(workspace_error)?.map_err(workspace_error)?
                    .ok_or_else(||workspace_error(()))?;
                let backend=LocalMemoriesBackend::from_memory_root(self.scope.root().to_path_buf());
                let result=backend.read(ReadMemoryRequest {path:input.path,line_offset:1,
                    max_lines:None,max_tokens:128*1024}).await.map_err(workspace_error)?;
                self.scope.assert_current().map_err(workspace_error)?;
                if result.truncated || result.content != full {return Err(workspace_error(()));}
                Ok(Box::new(JsonToolOutput::new(serde_json::to_value(result).map_err(workspace_error)?))
                    as Box<dyn codex_extension_api::ToolOutput>)
            } else if self.name=="write" {
                let input:WorkspaceWrite=serde_json::from_value(query).map_err(workspace_error)?;
                let path=input.path.clone();
                tokio::task::spawn_blocking(move||scope.write_text(&input.path,&input.content,input.expected_text.as_deref()))
                    .await.map_err(workspace_error)?.map_err(workspace_error)?;
                Ok(Box::new(JsonToolOutput::new(serde_json::json!({"path":path,"written":true})))
                    as Box<dyn codex_extension_api::ToolOutput>)
            } else {
                let input:WorkspaceRemove=serde_json::from_value(query).map_err(workspace_error)?;
                let path=input.path.clone();
                tokio::task::spawn_blocking(move||scope.remove_text(&input.path,&input.expected_text))
                    .await.map_err(workspace_error)?.map_err(workspace_error)?;
                Ok(Box::new(JsonToolOutput::new(serde_json::json!({"path":path,"removed":true})))
                    as Box<dyn codex_extension_api::ToolOutput>)
            }
        })
    }
}
