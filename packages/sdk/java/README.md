## @aglit-ai/sdk-java

Java client scaffold generated from the Aglit AI OpenAPI specs.

- Generated code lives in `generated/` (desktop + tools).
- Add your `pom.xml` and wire `generated/` as sources/resources.
- Generation: `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs java --run`.
- Publish: deploy to Maven Central/OSSRH with your credentials.
- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL`).

### Install

```bash
cd generated/desktop
./gradlew publishToMavenLocal
```

### Example: create chat (root agent)

```java
import org.openapitools.client.ApiClient;
import org.openapitools.client.ApiException;
import org.openapitools.client.Configuration;
import org.openapitools.client.api.ChatsApi;
import org.openapitools.client.model.CreateChatRequest;

public class ChatExample {
  public static void main(String[] args) throws ApiException {
    ApiClient client = Configuration.getDefaultApiClient();
    client.setBasePath("http://127.0.0.1:49217");
    ChatsApi api = new ChatsApi(client);

    var body = new CreateChatRequest()
        .employeeId("root-agent")
        .initialText("Hello from @aglit-ai/sdk-java");

    var resp = api.createChat(body);
    System.out.println("chat id: " + resp.getChat().getId());
  }
}
```
