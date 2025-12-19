package com.aglitai.sdk

import com.aglitai.sdk.desktop.api.ChatsApi
import com.aglitai.sdk.desktop.core.{ApiInvoker, Configuration, ServerConfiguration}
import com.aglitai.sdk.desktop.model.CreateChatRequest
import org.scalatest.funsuite.AnyFunSuite

class ChatExampleTest extends AnyFunSuite {
  test("create chat") {
    val base = sys.env.get("AGLIT_DESKTOP_BASE_URL").orElse {
      sys.env.get("SERVER_PORT").orElse(sys.env.get("PORT")).map(p => s"http://127.0.0.1:$p")
    }.getOrElse(Configuration().basePath) // fall back to generated default

    val cfg = new Configuration(basePath = base, server = new ServerConfiguration(base))
    val api = new ChatsApi(ApiInvoker(cfg))
    val body = CreateChatRequest(agentId = Some("root-agent"), initialText = Some("Hello from sdk-scala test"))
    val resp = api.createChat(body)
    println(s"chat id ${resp.chat.flatMap(_.id)}")
  }
}
