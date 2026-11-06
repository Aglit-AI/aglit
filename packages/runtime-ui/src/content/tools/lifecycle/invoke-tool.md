# Invoke Tool

Execute tools via JSON-RPC 2.0 over IPC. The SDK routes requests through the IPC broker so there is no unauthenticated HTTP surface on loopback.

> **OpenAPI Reference:** See `executeTool` operation in `packages/types/schema/tools-api.openapi.yaml`
> for `ToolExecutionRequest` and `ToolExecutionResponse` schemas with examples.

Provide a `sessionId` so logs land in `~/Library/Logs/@aglit-ai/desktop-app/` under the correct run.

## Install

```bash
pnpm add @aglit-ai/sdk
# or: npm install @aglit-ai/sdk
```

## TypeScript

```ts
import { executeTool } from '@aglit-ai/sdk';

const employeeId = 'root-agent';

const response = await executeTool({
  employeeId,
  request: {
    jsonrpc: '2.0',
    id: 'sdk-example',
    params: {
      name: 'p1_system',
      arguments: {
        action: 'speak',
        text: 'Hello from the SDK',
        x_aglit_ai_tool_reason: 'Docs demo: speak text',
      },
    },
    context: {
      sessionId: `sdk-session-${Date.now()}`,
      employeeId,
    },
  },
});

console.log('tool response', response.data?.result);
```

## JavaScript (CommonJS)

```js
const { executeTool } = require('@aglit-ai/sdk');

(async () => {
  const response = await executeTool({
    employeeId: 'root-agent',
    request: {
      jsonrpc: '2.0',
      id: 'sdk-example',
      params: {
        name: 'p1_system',
        arguments: {
          action: 'speak',
          text: 'Hello from the SDK',
          x_aglit_ai_tool_reason: 'Docs demo: speak text',
        },
      },
      context: {
        employeeId: 'root-agent',
        sessionId: 'sdk-session',
      },
    },
  });
  console.log(JSON.stringify(response, null, 2));
})();
```

## Required Parameters

All tool invocations **must** include:

- `x_aglit_ai_tool_reason` — Brief explanation of why the tool is being executed (enforced by the IPC broker)
- `employeeId` — Target agent (`root-agent` by default)
- `sessionId` — Links logs and state to a specific run

## IPC Configuration

On macOS, the SDK routes requests through a signed XPC helper. The broker only accepts requests from trusted apps. For local development, set `AGLIT_SDK_XPC_ONLY=0` to use the legacy socket config.

The IPC config path defaults to `<user-data>/ipc/sdk-ipc.json`. Override with `AGLIT_SDK_IPC_CONFIG_PATH` if needed.
