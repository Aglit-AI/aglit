import os
import sys

BASE_PATH = os.path.join(os.path.dirname(__file__), '..', 'generated', 'desktop')
sys.path.append(BASE_PATH)

import openapi_client  # type: ignore
from openapi_client.apis import ChatsApi  # type: ignore
from openapi_client import Configuration  # type: ignore
from openapi_client.models import CreateChatRequest  # type: ignore


def main():
  cfg = Configuration()
  base_override = os.environ.get('AGLIT_DESKTOP_BASE_URL')
  if not base_override:
    port = os.environ.get('SERVER_PORT') or os.environ.get('PORT')
    if port:
      base_override = f"http://127.0.0.1:{port}"
  if base_override:
    cfg.host = base_override

  api = ChatsApi(api_client=openapi_client.ApiClient(configuration=cfg))
  body = CreateChatRequest(agent_id="root-agent", initial_text="Hello from sdk-python test")
  resp = api.create_chat(body)
  chat = getattr(resp, "chat", None)
  print("chat id", getattr(chat, "id", None))


if __name__ == "__main__":
  main()
