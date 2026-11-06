## @aglit-ai/sdk-python

Python client package (PyPI target).

- Generated clients land in `generated/` via `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs python --run`.
- Add your `pyproject.toml`/packaging metadata here and point package data at `generated/`.
- Publish target: PyPI (e.g., `python -m build && twine upload dist/*`).
- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL`).

Notes:
- Specs come from `@aglit-ai/types/schema/api.openapi.yaml` and `tools-api.openapi.yaml`.
- Keep generation in the publish flow to avoid stale clients.

### Install

```bash
pip install openapi-client
```

### Example: create chat (root agent)

```python
from openapi_client import ApiClient, Configuration
from openapi_client.api.chats_api import ChatsApi
from openapi_client.model.create_chat_request import CreateChatRequest

cfg = Configuration(host="http://127.0.0.1:49217")
client = ApiClient(configuration=cfg)
api = ChatsApi(api_client=client)

body = CreateChatRequest(employee_id="root-agent", initial_text="Hello from @aglit-ai/sdk-python")
resp = api.create_chat(body)
print("chat id", getattr(getattr(resp, "chat", None), "id", None))
```
