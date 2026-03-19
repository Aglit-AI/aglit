import test from 'node:test';
import assert from 'node:assert/strict';

import { GIZMO_AGENT } from './gizmo.js';
import { DEFAULT_WORKSPACE_PACKAGE } from '../manifest.js';

const prompt = GIZMO_AGENT.systemPrompt ?? '';
const gizmoTools = new Set<string>((GIZMO_AGENT.toolIds ?? []) as string[]);

test('Gizmo is visible in default workspace resources', () => {
  assert.equal(GIZMO_AGENT.hidden, false);
  const manifestAgents = DEFAULT_WORKSPACE_PACKAGE.resources.agents ?? [];
  assert.ok(
    manifestAgents.some(agent => agent.id === GIZMO_AGENT.id),
    'Gizmo must be included in default workspace manifest agents'
  );
});

test('Gizmo includes required engineering and integration tools', () => {
  const requiredTools = [
    'p1_terminal',
    'p1_file',
    'p1_browser',
    'p1_desktop',
    'p1_custom',
    'p1_tool',
    'p1_chat',
    'p1_system',
    'custom_web_chatgpt',
    'custom_web_github',
    'custom_web_vercel',
    'custom_web_linear',
    'custom_web_jira',
    'custom_web_confluence',
    'custom_web_datadog',
    'custom_web_google_docs',
    'custom_web_google_sheets',
  ];

  for (const toolId of requiredTools) {
    assert.ok(gizmoTools.has(toolId), `Missing required tool: ${toolId}`);
  }
  assert.equal(gizmoTools.has('p1_code'), false, 'p1_code should remain disabled for Gizmo');
});

test('Gizmo prompt enforces reproduce-first and e2e validation requirements', () => {
  assert.match(prompt, /Reproduce before fix:/);
  assert.match(prompt, /Replicate the reported issue and capture concrete evidence\./);
  assert.match(prompt, /Test end-to-end:/);
  assert.match(prompt, /Every implemented feature or fix must be validated with an E2E path/);
});

test('Gizmo prompt requires PR evidence including videos or screenshots', () => {
  assert.match(prompt, /Create\/update a GitHub PR/);
  assert.match(prompt, /Include screenshots and\/or short videos attached in the PR\./);
});
