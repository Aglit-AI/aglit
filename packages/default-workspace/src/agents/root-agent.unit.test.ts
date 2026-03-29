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
