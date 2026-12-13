//! A thin C boundary over the upstream Codex in-process app server.
//! No HTTP listener, credential export, shell process, or second agent loop.
#![recursion_limit = "256"]

use std::{ffi::{CStr, CString, c_char}, path::PathBuf, sync::{Mutex, OnceLock}, thread};
use codex_app_server_client::{InProcessAppServerClient, InProcessClientStartArgs, InProcessServerEvent};
use codex_app_server_protocol::{ClientRequest, JSONRPCErrorError, RequestId};
use codex_config::{CloudConfigBundleLoader, LoaderOverrides};
use codex_core::config::{ConfigBuilder, ConfigOverrides};
use serde_json::{Value, json};
use tokio::sync::mpsc;

mod memory;

type Callback = extern "C" fn(*const c_char, u64);
struct Host { sender: mpsc::Sender<Value>, worker: thread::JoinHandle<()> }
static HOST: OnceLock<Mutex<Option<Host>>> = OnceLock::new();

fn emit(callback: Callback, context: u64, value: Value) {
    if let Ok(text) = CString::new(value.to_string()) { callback(text.as_ptr(), context); }
}

async fn start(root: PathBuf, proxy_port: u16) -> std::io::Result<InProcessAppServerClient> {
    let home = root.join("codex");
    let cwd = root.join("runtime");
    // Shared access tokens are process-memory only. Clear the previous engine's
    // ephemeral entry before binding, without touching file/keyring OAuth.
    codex_login::auth::logout(&home, codex_config::types::AuthCredentialsStoreMode::Ephemeral,
        codex_login::auth::AuthKeyringBackendKind::default())?;
    std::fs::create_dir_all(&home)?;
    std::fs::create_dir_all(&cwd)?;
    // The native app owns this home. Never load the development host's config/auth.
    let loader = LoaderOverrides { ignore_project_config: true, ignore_user_config: true, ..Default::default() };
    let mut overrides = vec![
        ("forced_login_method".into(), "chatgpt".into()),
        ("cli_auth_credentials_store".into(), "file".into()),
        ("features.shell_tool".into(), false.into()),
        ("features.unified_exec".into(), false.into()),
        ("features.shell_snapshot".into(), false.into()),
        ("features.multi_agent".into(), false.into()),
        ("features.code_mode".into(), false.into()),
        ("features.code_mode_only".into(), false.into()),
        ("features.code_mode_host".into(), false.into()),
        ("features.code_mode_prewarm".into(), false.into()),
        ("web_search".into(), "disabled".into()),
    ];
    // Codex checks the active server configuration again on resume and
    // turn/start. A thread-only override leaves the server on its default.
    // Only the native lease can supply this port. Credentials stay in memory.
    if proxy_port != 0 {
        overrides.extend([
            ("model_provider".into(), "aglit-mobile-proxy".into()),
            ("model_providers.aglit-mobile-proxy.name".into(), "On-device OAuth provider".into()),
            ("model_providers.aglit-mobile-proxy.base_url".into(), format!("http://127.0.0.1:{proxy_port}/v1").into()),
            ("model_providers.aglit-mobile-proxy.wire_api".into(), "responses".into()),
            ("model_providers.aglit-mobile-proxy.requires_openai_auth".into(), false.into()),
            ("model_providers.aglit-mobile-proxy.supports_websockets".into(), false.into()),
            ("model_providers.aglit-mobile-proxy.env_http_headers.Authorization".into(), "AGLIT_MOBILE_PROXY_AUTHORIZATION".into()),
        ]);
    }
    let cloud = CloudConfigBundleLoader::default();
    let config = ConfigBuilder::default().codex_home(home)
        .cli_overrides(overrides.clone()).loader_overrides(loader.clone())
        .cloud_config_bundle(cloud.clone())
        .harness_overrides(ConfigOverrides { cwd: Some(cwd), ..Default::default() }).build().await?;
    // The local thread store needs the original home's SQLite handle for
    // paginated history. Without it, resume fails with unsupported list_turns.
    // Upstream initializes/backfills this index from the existing rollouts;
    // never replace a saved thread or synthesize conversation history.
    let state_db = codex_core::init_state_db(&config).await.ok_or_else(||
        std::io::Error::other("Could not open saved Codex history. Existing files were preserved."))?;
    // Mobile computer actions use app dynamic tools, without subprocess executors.
    let environment = codex_app_server_client::EnvironmentManager::without_environments(config.http_client_factory());
    InProcessAppServerClient::start(InProcessClientStartArgs {
        arg0_paths: Default::default(), config: std::sync::Arc::new(config), cli_overrides: overrides,
        loader_overrides: loader, strict_config: true, cloud_config_bundle: cloud,
        embedded_network_policy: Default::default(),
        feedback: codex_feedback::CodexFeedback::new(),
        log_db: None, state_db: Some(state_db), environment_manager: std::sync::Arc::new(environment),
        config_warnings: Vec::new(), session_source: codex_protocol::protocol::SessionSource::Custom("aglit_mobile".into()),
        enable_codex_api_key_env: false, client_name: "aglit_mobile".into(), client_version: "0.1.0".into(),
        experimental_api: true, mcp_server_openai_form_elicitation: false,
        opt_out_notification_methods: Vec::new(), channel_capacity: 128,
    }).await
}

fn allowed(value: &Value) -> bool {
    // This capability is only given to the native React bridge, never a WebView.
    match value.get("method").and_then(Value::as_str) {
        Some("account/login/start") => {
            let params = &value["params"];
            if params["type"] == "chatgpt" { true }
            else if params["type"] == "chatgptAuthTokens" {
                params.as_object().is_some_and(|fields| fields.keys().all(|key|
                    ["type", "accessToken", "chatgptAccountId", "chatgptPlanType"].contains(&key.as_str())))
                && params["accessToken"].as_str().is_some_and(|token|
                    !token.is_empty() && token.len() <= 65536 && !token.chars().any(char::is_control))
                && params["chatgptAccountId"].as_str().is_some_and(|id|
                    !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control))
                && (params.get("chatgptPlanType").is_none_or(|plan|
                    plan.as_str().is_some_and(|value| value.len() <= 64 && !value.chars().any(char::is_control))))
            } else { false }
        },
        Some("account/read" | "account/login/cancel" | "account/logout" | "model/list" |
             "thread/start" | "thread/resume" | "thread/name/set" |
             "turn/start" | "turn/steer" | "turn/interrupt" |
             "thread/realtime/start" | "thread/realtime/stop") => true,
        _ => false,
    }
}

/// Returns 0 on admission, -1 for invalid input/busy. Startup completion is an event.
/// The callback copies its string before returning; context is an opaque native generation.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn aglit_codex_start_scoped(root: *const c_char, callback: Callback, context: u64, proxy_port: u16) -> i32 {
    if root.is_null() { return -1; }
    let Ok(root) = (unsafe { CStr::from_ptr(root) }).to_str() else { return -1; };
    let root = PathBuf::from(root);
    if !root.is_absolute() { return -1; }
    let mut host = HOST.get_or_init(|| Mutex::new(None)).lock().unwrap();
    if host.is_some() { return -1; }
    let (sender, mut receiver) = mpsc::channel::<Value>(64);
    let worker = thread::Builder::new().name("aglit-codex".into()).stack_size(8 * 1024 * 1024).spawn(move || {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2)
            .thread_stack_size(8 * 1024 * 1024).enable_all().build();
        let Ok(runtime) = runtime else { emit(callback, context, json!({"method":"bridge/failed","params":{"message":"Codex runtime could not start"}})); return; };
        runtime.block_on(async move {
            let mut client = match start(root, proxy_port).await {
                Ok(client) => client,
                Err(error) => { emit(callback, context, json!({"method":"bridge/failed","params":{"message":error.to_string()}})); return; }
            };
            emit(callback, context, json!({"method":"bridge/ready"}));
            loop {
                tokio::select! {
                    command = receiver.recv() => {
                        let Some(command) = command else { break; };
                        if command["method"] == "bridge/stop" { break; }
                        let id = command.get("id").cloned().unwrap_or(Value::Null);
                        if command.get("method").is_none() {
                            if let Ok(id) = serde_json::from_value::<RequestId>(id) {
                                if let Some(result) = command.get("result") { let _ = client.resolve_server_request(id, result.clone()).await; }
                                else { let _ = client.reject_server_request(id, JSONRPCErrorError { code: -32603, message: "Mobile action denied".into(), data: None }).await; }
                            }
                            continue;
                        }
                        let handle = client.request_handle();
                        tokio::spawn(async move {
                            let id = command.get("id").cloned().unwrap_or(Value::Null);
                            if !allowed(&command) { emit(callback, context, json!({"id":id,"error":{"code":-32601,"message":"Unavailable mobile operation"}})); return; }
                            match serde_json::from_value::<ClientRequest>(command) {
                                Ok(request) => match handle.request(request).await {
                                    Ok(Ok(result)) => emit(callback, context, json!({"id":id,"result":result})),
                                    Ok(Err(error)) => emit(callback, context, json!({"id":id,"error":error})),
                                    Err(error) => emit(callback, context, json!({"id":id,"error":{"code":-32603,"message":error.to_string()}})),
                                },
                                Err(_) => emit(callback, context, json!({"id":id,"error":{"code":-32602,"message":"Invalid mobile request"}})),
                            }
                        });
                    },
                    event = client.next_event() => match event {
                        Some(InProcessServerEvent::ServerNotification(notification)) => {
                            if let Ok(value) = serde_json::to_value(notification) { emit(callback, context, value); }
                        },
                        Some(InProcessServerEvent::ServerRequest(request)) => {
                            if let Ok(value) = serde_json::to_value(request) { emit(callback, context, value); }
                        },
                        Some(InProcessServerEvent::Lagged { .. }) => {
                            emit(callback, context, json!({"method":"bridge/failed","params":{"message":"Codex event stream overflowed. Reopen this computer."}})); break;
                        },
                        None => break,
                    }
                }
            }
            let _ = client.shutdown().await;
        });
        runtime.shutdown_timeout(std::time::Duration::from_secs(3));
    });
    match worker { Ok(worker) => { *host = Some(Host { sender, worker }); 0 }, Err(_) => -1 }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn aglit_codex_send(message: *const c_char) -> i32 {
    if message.is_null() { return -1; }
    let bytes = unsafe { CStr::from_ptr(message) }.to_bytes();
    if bytes.len() > 512 * 1024 { return -1; }
    let Ok(value) = serde_json::from_slice(bytes) else { return -1; };
    let host = HOST.get_or_init(|| Mutex::new(None)).lock().unwrap();
    match host.as_ref() { Some(host) => if host.sender.try_send(value).is_ok() { 0 } else { -1 }, None => -1 }
}

#[unsafe(no_mangle)]
pub extern "C" fn aglit_codex_stop() {
    let host = HOST.get_or_init(|| Mutex::new(None)).lock().unwrap().take();
    if let Some(host) = host {
        drop(host.sender);
        // Caller runs off the UI thread. Closing the channel drains the embedded runtime.
        let _ = host.worker.join();
    }
}

/// Read-only native memory retrieval for the already-admitted mobile account.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn aglit_codex_memory_request(root: *const c_char, envelope: *const c_char,
    callback: Callback, context: u64) -> i32 {
    unsafe { memory::request(root, envelope, callback, context) }
}
