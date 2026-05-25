import test from 'node:test';
import assert from 'node:assert/strict';

import { ROOT_AGENT, ROOT_AGENT_TOOLS } from './root-agent.ts';

const rootTools = new Set<string>((ROOT_AGENT.toolIds ?? []) as string[]);

test('Root agent includes default custom Google tools', () => {
  const requiredGoogleTools = [
    'custom_web_gmail',
    'custom_web_google',
    'custom_web_google_analytics',
    'custom_web_google_calendar',
    'custom_web_google_docs',
    'custom_web_google_search_console',
    'custom_web_google_sheets',
    'custom_web_google_slides',
  ];

  for (const toolId of requiredGoogleTools) {
    assert.ok(rootTools.has(toolId), `Missing default Google tool: ${toolId}`);
    assert.ok(ROOT_AGENT_TOOLS.includes(toolId as (typeof ROOT_AGENT_TOOLS)[number]));
  }
});

test('Root agent includes default custom web AI tools', () => {
  const requiredAiTools = [
    'custom_web_chatgpt',
    'custom_web_gemini',
    'custom_web_claude',
    'custom_web_grok',
  ];

  for (const toolId of requiredAiTools) {
    assert.ok(rootTools.has(toolId), `Missing default AI tool: ${toolId}`);
    assert.ok(ROOT_AGENT_TOOLS.includes(toolId as (typeof ROOT_AGENT_TOOLS)[number]));
  }
});

test('Root agent does not expose approvals as a normal tool', () => {
  assert.equal(rootTools.has('p1_approvals'), false);
  assert.equal(ROOT_AGENT_TOOLS.includes('p1_approvals' as any), false);
});

test('Root agent prompt includes proactive environment recovery guidance', () => {
  assert.match(ROOT_AGENT.systemPrompt, /Be proactive about environment recovery/i);
  assert.match(ROOT_AGENT.systemPrompt, /Never approve your own pending tool executions/i);
});

test('Root agent prompt scores reversible Google workspace edits below approval threshold', () => {
  assert.match(
    ROOT_AGENT.systemPrompt,
    /Score reversible Google Docs\/Sheets\/Slides document creation and content edits as moderate risk/i
  );
  assert.match(ROOT_AGENT.systemPrompt, /Creating a new spreadsheet/i);
  assert.match(ROOT_AGENT.systemPrompt, /entering known credentials into an expected login form/i);
  assert.match(
    ROOT_AGENT.systemPrompt,
    /Inputting known credentials, verification codes, account names/i
  );
  assert.match(ROOT_AGENT.systemPrompt, /use `p1_passwords` to retrieve configured credentials/i);
  assert.match(ROOT_AGENT.systemPrompt, /never include it in messages, tool reasons/i);
  assert.match(ROOT_AGENT.systemPrompt, /sharing externally/i);
  assert.match(ROOT_AGENT.systemPrompt, /buying products\/checkout/i);
});
