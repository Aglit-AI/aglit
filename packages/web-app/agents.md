# Web Tool Action-Contract Workflow

When updating custom web tools, keep action contracts generated and action handlers isolated by tool:

1. Run `pnpm run generate:web-action-contracts`.
2. Keep each tool action implementation under `packages/default-workspace/src/tools/custom_web_*/actions/generated/`.
3. Keep per-action schema proposals in `action-schemas.generated.json` for each tool.
4. Use the generated per-tool action map (`actions/generated/index.ts`) as the dispatch source.
5. For tool entrypoints, route actions through generated handlers; do not inline large action logic in `main.ts`.

Validation:

- Run `pnpm run check:action-tools` after generation to confirm action coverage against each `spec.openapi.json`.

MCP compatibility for AI web tools (`custom_web_chatgpt`, `custom_web_gemini`, `custom_web_grok`, `custom_web_suno`):

- Keep runtime schemas flat for MCP/tool-calling reliability.
- Input schema must stay: `action`, `prompt`, `fileAssetPaths`, `tabId`.
- Output schema must stay: `response`, `attachments`.
- Per-action contracts must be emitted in `action-schemas.generated.json` as explicit `inputSchema` + `outputSchema` pairs.
