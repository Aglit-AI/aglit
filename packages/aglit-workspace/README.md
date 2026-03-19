# @aglit-ai/aglit-workspace

Company package for Aglit's own agents, tasks, profiles, and tool references.

## Security design principles

- Low-risk workflows are root-agent tasks.
  - Designer task
  - Desktop app release task
  - Marketing video task
- Internal branding rollout can run through Lucas for repo + external surface coordination.
  - Branding assets rollout task
- High-risk prompt-injection surfaces are isolated into dedicated agents.
  - Cloudflare security agent (`Ethan`)
  - Reddit moderation agent (`Maya`)
- Internal engineering tasks can route to the dedicated Aglit engineering agent.
  - Aglit engineering agent (`Lucas`) with codebase path `~/Projects/aglit-ai`
- High-risk agents are restricted by:
  - strict browser allowlists
  - containerized terminal execution
  - browser-only desktop app access

## Included resources

- 9 on-demand managed tasks (root-agent + Lucas engineering workflows)
- 3 managed agents (Cloudflare, Reddit, and Lucas engineering)
- Browser/container/desktop profiles for high-risk agents
- Custom tool allowlist for high-risk flows
- Home widgets (line chart + metric tiles) backed by runtime JSON files

## Import

```ts
import { AGLIT_AGLIT_PACKAGE } from '@aglit-ai/aglit-workspace';

console.log(AGLIT_AGLIT_PACKAGE.resources.tasks.map(t => t.id));
```

## Import (local macOS path example)

```ts
import { AGLIT_AGLIT_PACKAGE } from '/Users/allen/Projects/aglit-ai/packages/aglit-workspace/dist/src/index.js';

console.log(AGLIT_AGLIT_PACKAGE.slug);
```

## macOS defaults export/import path example

```bash
pnpm --filter @aglit-ai/aglit-workspace run build
pnpm --filter @aglit-ai/aglit-workspace run export:defaults \
  "$HOME/Library/Application Support/Aglit AI (Dev)/agents/root-agent/imports/aglit-workspace/defaults"
```

## macOS direct import into local dev userData (tracked + prefixed IDs)

```bash
pnpm --filter @aglit-ai/aglit-workspace run build
pnpm --filter @aglit-ai/aglit-workspace run import:user-data \
  "$HOME/Library/Application Support/Aglit AI (Dev)"
```

This writes imported agents/tasks/profiles directly into local dev userData with
an `import<hash>_` prefix on all imported IDs and `importSource` metadata.

## Aglit-Aglit Example (always in sync)

```ts
import { createAglitAglitExample } from '@aglit-ai/aglit-workspace';

const example = createAglitAglitExample();
console.log(example);
```

`createAglitAglitExample()` is derived directly from `AGLIT_AGLIT_PACKAGE`, so the example data stays in sync with the imported package resources.

## Electron Automation E2E (Aglit + Meridian)

Runs the `p1_browser` `runtime=electron-automation` E2E that:
- opens Aglit
- opens Meridian
- attaches to each via CDP
- runs the same browser-tool smoke checks (`navigate` attach-only, `view`, `execute_javascript`)

```bash
RUN_ELECTRON_AUTOMATION_E2E=1 \
pnpm --filter @aglit-ai/aglit-workspace run test:e2e:electron-automation
```

Optional launch overrides (if auto-open by bundle ID is not sufficient):
- `ELECTRON_AUTOMATION_E2E_AGLIT_EXECUTABLE`
- `ELECTRON_AUTOMATION_E2E_MERIDIAN_EXECUTABLE`
- `ELECTRON_AUTOMATION_E2E_AGLIT_APP_ID` (default: `com.github.Electron`)
- `ELECTRON_AUTOMATION_E2E_MERIDIAN_APP_ID` (default: `com.meridian.desktop.staging`)
- `ELECTRON_AUTOMATION_E2E_AGLIT_AUTOMATION_ID` (default: `aglit`)
- `ELECTRON_AUTOMATION_E2E_MERIDIAN_AUTOMATION_ID` (default: `meridian`)
