import type { AglitTaskTemplate } from '@aglit-ai/template-aglit';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-aglit';

export const AGLIT_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'aglit-release-canary-on-demand',
    name: 'Aglit Release Canary Validation',
    description:
      'Run the release flow, open the generated canary app, complete Gemini OAuth, and send hello.',
    agentId: 'root-agent',
    categories: ['aglit', 'release', 'canary'],
    message: `Execute this release canary checklist end-to-end:
1. Run the desktop release/deploy command from the aglit-ai repo.
2. Open the generated canary desktop app build.
3. Complete Gemini OAuth inside the canary app if login is pending.
4. Send a "hello" message using Gemini in the canary app.
5. Return a concise pass/fail report with proof notes for each step.`,
  }),
  createOnDemandCreateChatTask({
    id: 'aglit-cloudflare-errors-triage-on-demand',
    name: 'Aglit Cloudflare 24h Error Triage',
    description:
      'Review Cloudflare errors from the last 24 hours and create Linear tickets for patch-worthy issues.',
    agentId: 'root-agent',
    categories: ['aglit', 'ops', 'cloudflare', 'linear'],
    message: `Run this operations triage flow:
1. Review Cloudflare error logs for the past 24 hours.
2. Identify issues that should be patched (user impact, recurrence, severity).
3. For each patch-worthy issue, create a Linear ticket with a crisp title, repro clues, and priority.
4. Return a summary with created ticket IDs/links and a "no-action" rationale for any skipped errors.`,
  }),
];
