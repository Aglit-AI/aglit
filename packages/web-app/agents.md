# Web Tool Action-Contract Workflow

When updating custom web tools, keep action contracts generated and action handlers isolated by tool:

1. Run `pnpm run generate:web-action-contracts`.
2. Keep each tool action implementation under `packages/pipeline-app/workspaces/defaults/src/tools/custom_web_*/actions/generated/`.
3. Keep per-action schema proposals in `action-schemas.generated.json` for each tool.
4. Use the generated per-tool action map (`actions/generated/index.ts`) as the dispatch source.
5. For tool entrypoints, route actions through generated handlers; do not inline large action logic in `main.ts`.

Validation:

- Run `pnpm run check:action-tools` after generation to confirm action coverage against each `spec.openapi.json`.

Website-only workflows use `p1_codex_browser` (or `p1_codex_computer` for native apps). Do not add standalone website wrappers for search engines, news sites, or model chat websites. Custom tools are reserved for API-backed automation such as Gmail, Drive, Docs, Sheets and Slides.
