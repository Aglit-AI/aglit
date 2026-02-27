import type { AglitTaskTemplate } from '@aglit-ai/template-aglit';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-aglit';

export const AGLIT_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'aglit-designer-on-demand',
    name: 'Aglit Designer Task',
    description:
      'Run a low-risk product design task in root agent context and return concrete design output.',
    agentId: 'root-agent',
    categories: ['aglit', 'design', 'on-demand'],
    message: `Run this product design task:
1. Produce a concrete design direction for the requested feature or flow.
2. Return a concise spec including layout notes, copy direction, and acceptance criteria.
3. List open questions that need human decision before implementation.`,
  }),
  createOnDemandCreateChatTask({
    id: 'aglit-release-canary-on-demand',
    name: 'Aglit Release Canary Validation',
    description:
      'Run the release flow, open the generated canary app, complete Gemini OAuth, and send hello.',
    agentId: 'root-agent',
    categories: ['aglit', 'release', 'canary', 'on-demand'],
    message: `Execute this release canary checklist end-to-end:
1. Run the desktop release/deploy command from the aglit-ai repo.
2. Open the generated canary desktop app build.
3. Complete Gemini OAuth inside the canary app if login is pending.
4. Send a "hello" message using Gemini in the canary app.
5. Return a concise pass/fail report with proof notes for each step.`,
  }),
  createOnDemandCreateChatTask({
    id: 'aglit-marketing-video-on-demand',
    name: 'Aglit Marketing Video Task',
    description: 'Run a low-risk marketing content generation task in root agent context.',
    agentId: 'root-agent',
    categories: ['aglit', 'marketing', 'video', 'on-demand'],
    message: `Run this marketing video task:
1. Draft a short-form launch video concept with script and shot plan.
2. Generate final production-ready prompt copy for the selected style.
3. Return the final deliverable package: concept, script, prompt, and publish checklist.`,
  }),
];
