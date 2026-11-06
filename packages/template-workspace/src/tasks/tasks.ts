import type { AglitTaskTemplate } from '../types';
import { createOnDemandCreateChatTask, createWebsiteLaunchTask } from './helpers';

export const TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'template-designer-on-demand',
    name: 'Template Designer Task',
    description: 'Low-risk root-agent task for product design requests.',
    employeeId: 'root-agent',
    categories: ['template', 'design', 'on-demand'],
    message: `Run this designer task:
1. Produce a concrete design direction for the requested scope.
2. Return a concise spec with layout notes, copy direction, and acceptance criteria.
3. Flag any open questions that need human decision.`,
  }),
  createOnDemandCreateChatTask({
    id: 'template-release-canary-on-demand',
    name: 'Template Canary Release Validation',
    description: 'Low-risk root-agent task for canary release validation.',
    employeeId: 'root-agent',
    categories: ['template', 'release', 'canary', 'on-demand'],
    message: `Execute this canary release checklist:
1. Run the desktop release/deploy command from the repository.
2. Open the generated canary app build.
3. Complete Gemini OAuth if required.
4. Send a "hello" message in the canary app.
5. Return pass/fail notes for each step.`,
  }),
  createOnDemandCreateChatTask({
    id: 'template-marketing-video-on-demand',
    name: 'Template Marketing Video Task',
    description: 'Low-risk root-agent task for marketing video generation.',
    employeeId: 'root-agent',
    categories: ['template', 'marketing', 'video', 'on-demand'],
    message: `Run this marketing video task:
1. Draft a short launch video concept with a script and shot plan.
2. Produce a production-ready generation prompt.
3. Return concept, script, prompt, and a publish checklist.`,
  }),
  createWebsiteLaunchTask({
    id: 'template-website-launch-on-demand',
    name: 'Build and Deploy Website on Vercel',
    description:
      'Build a website about a requested topic, get Gmail auth into the right user context, and deploy it to Vercel.',
    categories: ['template', 'website', 'launch', 'on-demand'],
  }),
];

export const TEMPLATE_TASKS = TASKS;
