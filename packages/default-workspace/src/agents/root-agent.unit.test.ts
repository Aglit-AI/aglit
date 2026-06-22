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

test('Root agent prompt requires proof for visible bugfix and stream validation work', () => {
  assert.match(ROOT_AGENT.systemPrompt, /For bug fixes, UI\/runtime repairs/i);
  assert.match(
    ROOT_AGENT.systemPrompt,
    /treat proof as required before calling `respond_to_user`/i
  );
  assert.match(
    ROOT_AGENT.systemPrompt,
    /If a hint names proof, screenshots, artifacts, validation, or evidence/i
  );
});

test('Root agent delegation prompt inherits provider settings by default', () => {
  assert.match(ROOT_AGENT.systemPrompt, /Omit provider\/model arguments by default/i);
  assert.match(
    ROOT_AGENT.systemPrompt,
    /inherits the target agent's configured provider settings/i
  );
  assert.match(ROOT_AGENT.systemPrompt, /pass provider\/model only when the user explicitly asks/i);
  assert.doesNotMatch(ROOT_AGENT.systemPrompt, /Prefer `provider: "aglit"`/i);
});

test('Root agent image-to-3D workflow prefers provider-native imagegen over ChatGPT cleanup', () => {
  assert.match(ROOT_AGENT.systemPrompt, /IMAGE-TO-3D model workflow order/i);
  assert.match(ROOT_AGENT.systemPrompt, /native `imagegen` skill/i);
  assert.match(ROOT_AGENT.systemPrompt, /not an Aglit MCP tool/i);
  assert.match(ROOT_AGENT.systemPrompt, /Only fall back to `custom_web_chatgpt` image editing/i);
  assert.doesNotMatch(
    ROOT_AGENT.systemPrompt,
    /Use `custom_web_chatgpt` first to clean the source image/i
  );
  assert.doesNotMatch(ROOT_AGENT.systemPrompt, /skip ChatGPT cleanup/i);
});

test('Root agent image-to-3D workflow has deterministic managed-session verification rules', () => {
  assert.match(ROOT_AGENT.systemPrompt, /finished 3D model itself/i);
  assert.match(
    ROOT_AGENT.systemPrompt,
    /Do not use the 2D source, cleanup, reference, or texture image/i
  );
  assert.match(ROOT_AGENT.systemPrompt, /`meshy_image_to_3d`/i);
  assert.match(
    ROOT_AGENT.systemPrompt,
    /legacy UI draft actions `create_3d_from_image` or `texture_with_images`/i
  );
  assert.match(ROOT_AGENT.systemPrompt, /`should_texture: true`/i);
  assert.match(ROOT_AGENT.systemPrompt, /`enable_pbr: true`/i);
  assert.match(ROOT_AGENT.systemPrompt, /`target_formats: \["glb"\]`/i);
  assert.match(ROOT_AGENT.systemPrompt, /`meshy_retexture`/i);
  assert.match(ROOT_AGENT.systemPrompt, /`meshy_get_task_status`/i);
  assert.match(ROOT_AGENT.systemPrompt, /`open_asset`/i);
  assert.match(
    ROOT_AGENT.systemPrompt,
    /Final proof for a 3D-model request must show the generated 3D model itself/i
  );
  assert.match(
    ROOT_AGENT.systemPrompt,
    /source image, imagegen output, ChatGPT cleanup image, or texture\/reference image is intermediate proof only/i
  );
  assert.match(ROOT_AGENT.systemPrompt, /downloaded non-empty GLB\/STL\/OBJ artifact/i);
  assert.match(
    ROOT_AGENT.systemPrompt,
    /only after one concrete attempt to capture a model preview\/render/i
  );
  assert.match(ROOT_AGENT.systemPrompt, /do not start a localhost HTTP server/i);
  assert.match(ROOT_AGENT.systemPrompt, /file:\/\/` preview/i);
  assert.match(ROOT_AGENT.systemPrompt, /finish the response with the model artifact/i);
  assert.match(ROOT_AGENT.systemPrompt, /API-backed path/i);
  assert.match(ROOT_AGENT.systemPrompt, /succeeded task with GLB\/model URLs/i);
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
