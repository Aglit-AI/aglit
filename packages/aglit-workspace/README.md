# @aglit-ai/aglit-workspace

Static code-owned configuration for Aglit's managed-device agent.

The package contains stable workspace and agent configuration, demo-team guidance, task templates, skills, and a demo inquiry tool. The inquiry tool sends a summary through the public hire-request endpoint and reads the signed-in customer email from the authenticated chat session.

The managed-device registry owns device identity, platform, routing, access, rollout, and public-key
metadata. A managed device's user-facing agent name is always its device name. Runtime stream startup, dev-process orchestration, and device access remain outside this workspace package.

Email allowlists, mailbox aliases, and `emailTaskTriggers` remain in the managed-device registry.
They feed the runtime's built-in email-task router and are intentionally independent of workspace
task templates.

```mermaid
flowchart LR
  Agent[Agent configuration + demo guidance] --> Bootstrap[Small generated bootstrap summary]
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
