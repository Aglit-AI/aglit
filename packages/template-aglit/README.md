# @aglit-ai/template-aglit

Starter template for a company-specific Aglit repo package.

## Security-first design split

- Low-risk automations should be root-agent tasks:
  - Designer task
  - Canary release validation task
  - Marketing video task
- High-risk prompt-injection surfaces should be isolated agents:
  - Cloudflare security agent (`Ethan`)
  - Reddit moderation agent (`Maya`)
- Isolated agents use strict browser allowlists plus containerized terminal restrictions.

## What this package demonstrates

- Two high-risk isolated agent definitions with explicit security profiles
- Custom tool metadata records
- On-demand root-agent task definitions using `p1_chat` create-chat flows
- Browser profile restrictions (domain allowlists)
- Container/terminal profile restrictions
- Desktop app profile restrictions

## Suggested package structure

- `src/agents/*` - typed `AgentConfig` exports
- `src/tasks/*` - typed task templates and helper builders
- `src/tools/*` - custom tool metadata records
- `src/profiles/*` - browser/container/desktop profile definitions
- `src/conventions/*` - naming, security, and lifecycle conventions
- `src/manifest.ts` - single import entry that aggregates all resources

## Usage

```ts
import { TEMPLATE_AGLIT_PACKAGE } from '@aglit-ai/template-aglit';

console.log({
  tasks: TEMPLATE_AGLIT_PACKAGE.resources.tasks.map(t => t.id),
  isolatedAgents: TEMPLATE_AGLIT_PACKAGE.resources.agents.map(a => a.id),
});
```

## GitHub template readiness

This folder includes `.github` issue templates, PR template, and CI validation workflow so it can be promoted to a standalone GitHub template repository.

When this folder is moved to its own repo, enable **Settings -> Template repository**.
