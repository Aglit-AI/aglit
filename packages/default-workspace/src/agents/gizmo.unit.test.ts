import test from 'node:test';
import assert from 'node:assert/strict';

import { GIZMO_AGENT } from './gizmo';
import { DEFAULT_WORKSPACE_PACKAGE } from '../manifest';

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
    'p1_todo',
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

test('Gizmo prompt requires the existing shared checkout and rejects alternate checkouts', () => {
  assert.match(prompt, /Shared-checkout safety \(mandatory\):/);
  assert.match(prompt, /Work only in the existing checkout selected for the task\./);
  assert.match(prompt, /Never create or reuse a git worktree, clone, alternate checkout/);
  assert.match(prompt, /Never repoint or share node_modules across checkouts\./);
  assert.doesNotMatch(prompt, /Create and use a dedicated git worktree/);
  assert.doesNotMatch(prompt, /Never implement in the main checkout\./);
});

test('Gizmo prompt enforces ChatGPT image-editing-path validation for related regressions', () => {
  assert.match(prompt, /ChatGPT custom tool regressions/);
  assert.match(prompt, /image-editing workflow \(image upload\/edit path\)/);
});

test('Gizmo prompt requires session-history, live-stream, and tool-code-path debugging flow', () => {
  assert.match(prompt, /load the session history\/tool executions first/);
  assert.match(prompt, /inspect live-stream frames\/events/);
  assert.match(prompt, /tool\/action implementation code path/);
});

test('Gizmo prompt requires todo gating for PR completion', () => {
  assert.match(prompt, /Todo gating \(mandatory\):/);
  assert.match(prompt, /Create\/update GitHub PR with attached screenshots\/videos/);
  assert.match(
    prompt,
    /Never call p1_system action=\"respond_to_user\" while required todos are unresolved/
  );
});
