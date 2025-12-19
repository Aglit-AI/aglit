use aglit_ai_sdk_rust::generated::desktop::apis::chats_api::create_chat;
use aglit_ai_sdk_rust::generated::desktop::apis::configuration::Configuration;
use aglit_ai_sdk_rust::generated::desktop::models::CreateChatRequest;

#[tokio::test]
async fn create_chat() {
    let mut cfg = Configuration::new();
    if let Ok(base) = std::env::var("AGLIT_DESKTOP_BASE_URL") {
        cfg.base_path = base;
    } else if let Ok(port) = std::env::var("SERVER_PORT").or_else(|_| std::env::var("PORT")) {
        cfg.base_path = format!("http://127.0.0.1:{}", port);
    }

    let body = CreateChatRequest {
        agent_id: Some("root-agent".into()),
        initial_text: Some("Hello from sdk-rust test".into()),
        ..Default::default()
    };

    let res = create_chat(&cfg, body).await;
    assert!(res.is_ok());
}
