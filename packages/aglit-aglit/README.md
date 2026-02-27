# @aglit-ai/aglit-aglit

Company package for Aglit's own agents, tasks, profiles, and tool references.

## Included resources

- On-demand create-chat tasks for:
  - release canary validation flow
  - Cloudflare 24h error triage + Linear ticketing
- Marketing video agent with restricted sites and container sandbox profile
- Reddit moderation/upsell agent restricted to Reddit and container sandbox profile
- Browser/container/desktop profiles used by those agents
- Custom tool records for Aglit's core web workflows

## Import

```ts
import { AGLIT_AGLIT_PACKAGE } from '@aglit-ai/aglit-aglit';

console.log(AGLIT_AGLIT_PACKAGE.resources.tasks.map(t => t.id));
```
