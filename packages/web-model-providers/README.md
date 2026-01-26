# Web Model Providers (Provider SPI)

Adapters that drive the web UI (ChatGPT, Claude, Gemini, Grok) via custom web tools
and expose a Provider SPI endpoint. Intended for exercising custom provider SPI
+ MCP tool execution flows.

## Providers

- chatgpt (alias: codex, openai)
- claude
- gemini
- grok

## Run (stdio)

```bash
pnpm exec tsx packages/web-model-providers/src/stdio.ts --provider chatgpt
```

## Run (http/SSE)

```bash
pnpm exec tsx packages/web-model-providers/src/http.ts --provider chatgpt --port 8089
```

## Register via p1_model (stdio example)

```json
{
  "action": "register_provider",
  "providerId": "web-chatgpt",
  "displayName": "Web ChatGPT",
  "transport": {
    "type": "stdio",
    "command": "pnpm",
    "args": [
      "exec",
      "tsx",
      "packages/web-model-providers/src/stdio.ts",
      "--provider",
      "chatgpt"
    ]
  }
}
```

## Tool Call Contract

The web model is prompted to respond with JSON only:

- Tool call:

```json
{
  "tool_calls": [
    { "name": "p1_system", "arguments": { "action": "time", "x_aglit_ai_tool_reason": "Check time" } }
  ]
}
```

- Final answer:

```json
{ "final": "Answer text" }
```

If no JSON is detected, the raw response text is used as the final answer.
