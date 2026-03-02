# @aglit-ai/aglit-aglit

Company package for Aglit's own agents, tasks, profiles, and tool references.

## Security design principles

- Low-risk workflows are root-agent tasks.
  - Designer task
  - Canary release validation task
  - Marketing video task
- High-risk prompt-injection surfaces are isolated into dedicated agents.
  - Cloudflare security agent (`Ethan`)
  - Reddit moderation agent (`Maya`)
- High-risk agents are restricted by:
  - strict browser allowlists
  - containerized terminal execution
  - browser-only desktop app access

## Included resources

- 3 on-demand root-agent tasks for low-risk operations and creation work
- 2 isolated high-risk agents (Cloudflare + Reddit)
- Browser/container/desktop profiles for high-risk agents
- Custom tool allowlist for high-risk flows

## Import

```ts
import { AGLIT_AGLIT_PACKAGE } from '@aglit-ai/aglit-aglit';

console.log(AGLIT_AGLIT_PACKAGE.resources.tasks.map(t => t.id));
```

## Import (local macOS path example)

```ts
import { AGLIT_AGLIT_PACKAGE } from '/Users/allen/Projects/aglit-ai/packages/aglit-aglit/dist/src/index.js';

console.log(AGLIT_AGLIT_PACKAGE.slug);
```

## macOS defaults export/import path example

```bash
pnpm --filter @aglit-ai/aglit-aglit run build
pnpm --filter @aglit-ai/aglit-aglit run export:defaults \
  "$HOME/Library/Application Support/Aglit AI (Dev)/agents/root-agent/imports/aglit-aglit/defaults"
```

## macOS direct import into local dev userData (tracked + prefixed IDs)

```bash
pnpm --filter @aglit-ai/aglit-aglit run build
pnpm --filter @aglit-ai/aglit-aglit run import:user-data \
  "$HOME/Library/Application Support/Aglit AI (Dev)"
```

This writes imported agents/tasks/profiles directly into local dev userData with
an `import<hash>_` prefix on all imported IDs and `importSource` metadata.

## Aglit-Aglit Example (always in sync)

```ts
import { createAglitAglitExample } from '@aglit-ai/aglit-aglit';

const example = createAglitAglitExample();
console.log(example);
```

`createAglitAglitExample()` is derived directly from `AGLIT_AGLIT_PACKAGE`, so the example data stays in sync with the imported package resources.
