## aglit-ai-sdk-rust

Rust client scaffold generated from the Aglit AI OpenAPI specs.

- Generated code lives in `generated/` (desktop + tools).
- Generation: `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs rust --run`.
- Publish: `cargo publish` from this directory after generation.
- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL`).

### Install

```bash
cargo add openapi
```

### Example: create chat (root agent)

```rust
use openapi::apis::configuration::Configuration;
use openapi::apis::chats_api::create_chat;
use openapi::models::CreateChatRequest;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut config = Configuration::new();
    config.base_path = "http://127.0.0.1:49217".to_string();

    let body = CreateChatRequest {
        employee_id: Some("root-agent".to_string()),
        initial_text: Some("Hello from aglit-ai-sdk-rust".to_string()),
        ..Default::default()
    };

    let resp = create_chat(&config, body).await?;
    println!("chat id {:?}", resp.chat.as_ref().and_then(|c| c.id.clone()));
    Ok(())
}
```
