# @aglit-ai/meridian-ai-aglit

Meridian package with managed tasks and widgets for lightweight Meridian validation and implementation workflows.

## Included resources

- On-demand Meridian smoke test task (open app, ask Meridian to "create a checker board", click/type in a cell)
- On-demand Meridian feature implementation task (waits for user feature request, then uses `p1_code`)
- Home widget for table-based smoke test results

## Import

```ts
import { MERIDIAN_AGLIT_PACKAGE } from '@aglit-ai/meridian-ai-aglit';

console.log(MERIDIAN_AGLIT_PACKAGE.resources.tasks.map(t => t.id));
```

## macOS defaults export/import path example

```bash
pnpm --filter @aglit-ai/meridian-ai-aglit run build
pnpm --filter @aglit-ai/meridian-ai-aglit run export:defaults \
  "$HOME/Library/Application Support/Aglit AI (Dev)/agents/root-agent/imports/meridian-ai-aglit/defaults"
```

## macOS direct import into local dev userData (tracked + prefixed IDs)

```bash
pnpm --filter @aglit-ai/meridian-ai-aglit run build
pnpm --filter @aglit-ai/meridian-ai-aglit run import:user-data \
  "$HOME/Library/Application Support/Aglit AI (Dev)"
```
