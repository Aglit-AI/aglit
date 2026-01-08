# Web and App Tools

Custom tools for common websites and desktop apps. These tools use the Aglit SDK to
open a site or app, run lightweight inspections, and return structured output.

## Layout

- `src/definitions/websites.ts`: Source list of supported sites.
- `src/shared/`: Shared runtime/helpers for SDK tool calls.
- `src/tools/`: Custom tool entrypoints + metadata (generated).
- `scripts/generate-tools.ts`: Regenerates tool directories from the source list.

## Regenerating tools

```bash
pnpm --filter @aglit-ai/web-and-app-tools run generate:tools
```

## Runtime expectations

Tool scripts rely on the Aglit SDK and standard environment variables:
- `AGLIT_API_URL` (or `SERVER_PORT`/`PORT`)
- `AGLIT_AGENT_ID`
- `AGLIT_SESSION_ID`

App tools use `p1_desktop` with `action: "view"` so index.json can drive precise
click coordinates without brittle DOM selectors.

Each tool emits JSON to stdout for easy inspection in tool runs.
