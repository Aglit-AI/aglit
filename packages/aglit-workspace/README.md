# @aglit-ai/aglit-workspace

Static code-owned configuration for Aglit's managed-device agent.

The package deliberately contains only:

- stable workspace/company identity needed for routing and branding;
- one stable base agent record;
- the shared base system prompt.

The managed-device registry owns device identity, platform, routing, access, rollout, and public-key
metadata. A managed device's user-facing agent name is always its device name. Runtime stream
startup, dev-process orchestration, tasks, widgets, custom tools, and custom profiles do not belong
in this workspace package.

Email allowlists, mailbox aliases, and `emailTaskTriggers` remain in the managed-device registry.
They feed the runtime's built-in email-task router and are intentionally independent of workspace
task templates.

```mermaid
flowchart LR
  Agent[Static base agent + prompt] --> Bootstrap[Small generated bootstrap summary]
  Device[Managed device registry] -->|device name, identity, access, email| Access[Scoped device access]
  Bootstrap --> Access
  Access --> Product[Web / mobile / desktop]
  Device --> Email[Built-in email-task router]
```

```ts
import { AGLIT_AGLIT_PACKAGE, AGLIT_BASE_SYSTEM_PROMPT } from '@aglit-ai/aglit-workspace';

console.log(AGLIT_AGLIT_PACKAGE.resources.agents[0]?.id);
console.log(AGLIT_BASE_SYSTEM_PROMPT);
```
