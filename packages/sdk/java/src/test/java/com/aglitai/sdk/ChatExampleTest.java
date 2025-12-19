package com.aglitai.sdk;

import com.aglitai.sdk.desktop.ApiClient;
import com.aglitai.sdk.desktop.ApiException;
import com.aglitai.sdk.desktop.Configuration;
import com.aglitai.sdk.desktop.api.ChatsApi;
import com.aglitai.sdk.desktop.model.CreateChatRequest;
import org.junit.jupiter.api.Test;

public class ChatExampleTest {
  @Test
  public void createChat() throws ApiException {
    ApiClient client = Configuration.getDefaultApiClient();
    String basePath = System.getenv("AGLIT_DESKTOP_BASE_URL");
    if (basePath != null && !basePath.isBlank()) {
      client.setBasePath(basePath);
    } else {
      String port = System.getenv("SERVER_PORT");
      if (port == null || port.isBlank()) port = System.getenv("PORT");
      if (port != null && !port.isBlank()) {
        client.setBasePath("http://127.0.0.1:" + port);
      }
    }
    ChatsApi api = new ChatsApi(client);

    var body = new CreateChatRequest()
        .agentId("root-agent")
        .initialText("Hello from sdk-java test");

    var resp = api.createChat(body);
    System.out.println("chat id: " + (resp.getChat() != null ? resp.getChat().getId() : null));
  }
}
