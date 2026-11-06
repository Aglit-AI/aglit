## @aglit-ai/sdk-javascript

JavaScript client package generated from the Aglit AI OpenAPI specs.

- Generated code is under `generated/` (desktop + tools APIs).
- Publish target: npm.
- Requires the Aglit AI desktop app running locally (uses IPC; no HTTP server needed for tool execution).

Notes:
- Code is generated via `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs javascript --run`.
- This package ships the generated JS source; no build step required beyond generation.

### Install

```bash
npm install @aglit-ai/sdk-javascript
# or: pnpm add @aglit-ai/sdk-javascript
```

### Example: create chat (root agent, IPC)

```js
import { ChatsApi, createIpcApiClient } from './generated/desktop/index.js';

const api = new ChatsApi(createIpcApiClient());

async function main() {
  const res = await api.createChat({
    employeeId: 'root-agent',
    initialText: 'Hello from @aglit-ai/sdk-javascript',
  });
  console.log('chat id', res.data?.chat?.id);
}

main().catch(err => console.error(err));
```
