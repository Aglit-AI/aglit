import type { AglitTaskTemplate } from '../types';
import { createOnDemandCreateChatTask } from './helpers';

export const TEMPLATE_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'template-on-demand-ops-check',
    name: 'Template Ops Check',
    description: 'Dummy on-demand task that starts a chat to run a template validation checklist.',
    agentId: 'template-agent',
    categories: ['template', 'ops'],
    message: `Run the template package validation checklist:
1. Verify all expected resources exist (agents, profiles, tools, tasks).
2. Confirm profile IDs referenced by agents match exported profile definitions.
3. Return a short pass/fail summary with any missing links.`,
  }),
];
