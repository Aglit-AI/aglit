## @aglit-ai/sdk-scala

Scala client scaffold generated from the Aglit AI OpenAPI specs using the `scala-sttp` generator.

- Generated code lives in `generated/` (desktop + tools).
- Add your build tool config (e.g., `build.sbt` or `pom.xml`) to publish.
- Generation: `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs scala --run`.
- Publish: publish to your Scala artifact repository (e.g., Maven Central) via sbt/maven settings.
- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL`).

### Install

```bash
sbt publishLocal
```

### Example: create chat (root agent)

```scala
import org.openapitools.client.api.ChatsApi
import org.openapitools.client.core.{ApiInvoker, Configuration, ServerConfiguration}
import org.openapitools.client.model.CreateChatRequest

object ChatExample extends App {
  val cfg = new Configuration(
    basePath = "http://127.0.0.1:49217",
    server = new ServerConfiguration("http://127.0.0.1:49217")
  )
  val api = new ChatsApi(ApiInvoker(cfg))

  val body = CreateChatRequest(employeeId = Some("root-agent"), initialText = Some("Hello from @aglit-ai/sdk-scala"))
  val resp = api.createChat(body)
  println(s"chat id ${resp.chat.flatMap(_.id)}")
}
```
