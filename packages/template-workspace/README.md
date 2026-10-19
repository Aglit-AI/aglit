# @aglit-ai/template-workspace

Starter template for a company-specific Aglit repo package.

## Security-first design split

- Low-risk automations should be root-agent tasks:
  - Designer task
  - Canary release validation task
  - Marketing video task
  - Website build + Vercel deploy task
- High-risk prompt-injection surfaces should be isolated agents:
  - Cloudflare security agent (`Ethan`)
  - Reddit moderation agent (`Maya`)
- Isolated agents use strict browser allowlists plus containerized terminal restrictions.

## What this package demonstrates

- Two high-risk isolated agent definitions with explicit security profiles
- Custom tool metadata records
- On-demand root-agent task definitions using `p1_chat` create-chat flows
- Parameterized website-launch task that can build a site about `{{parameters.topic}}`
- Gmail auth handoff guidance plus Vercel deployment guidance for shareable web launches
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
import { TEMPLATE_AGLIT_PACKAGE } from '@aglit-ai/template-workspace';

console.log({
  tasks: TEMPLATE_AGLIT_PACKAGE.resources.tasks.map(t => t.id),
  isolatedAgents: TEMPLATE_AGLIT_PACKAGE.resources.agents.map(a => a.id),
});
```

The default task catalog includes `template-website-launch-on-demand`, which is designed for requests like "build a website about x and deploy it to Vercel". Pass runtime parameters such as `topic` (and optionally `projectPath`) when invoking the task.

## GitHub template readiness

This folder includes `.github` issue templates, PR template, and CI validation workflow so it can be promoted to a standalone GitHub template repository.

When this folder is moved to its own repo, enable **Settings -> Template repository**.

## Build and distribution

`pnpm run build` prepares this package's compiled output. `pnpm run deploy`
requires that output and creates an installable package tarball in
`dist/release/` with the existing version. Its predeploy step replaces only
that generated release directory before packing, so earlier tarballs cannot
be packed into the next tarball. The package file list limits the archive to
its distributable source and build resources.

This command hands off a real distribution artifact. Runtime delivery belongs
to the consuming application build/deploy commands; no package registry upload
or runtime restart is performed by this library's deploy command.
