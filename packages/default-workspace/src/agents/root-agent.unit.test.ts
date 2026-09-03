import test from 'node:test';
import assert from 'node:assert/strict';

import { ROOT_AGENT, ROOT_AGENT_TOOLS } from './root-agent';

const rootTools = new Set<string>((ROOT_AGENT.toolIds ?? []) as string[]);
if (typeof ROOT_AGENT.systemPrompt !== 'string') {
  throw new Error('Root agent system prompt must be defined');
}
const systemPrompt: string = ROOT_AGENT.systemPrompt;

test('Root agent prompt does not introduce itself as Lucas', () => {
  assert.doesNotMatch(systemPrompt, /You are Lucas/i);
  assert.match(systemPrompt, /Never assume your name is Lucas/i);
  assert.match(systemPrompt, /Runtime injects your actual name/i);
});

test('Root agent prompt creates tasks for research and debug work', () => {
  assert.match(systemPrompt, /Keep `createTask` false only for super-simple chats/i);
  assert.match(systemPrompt, /Set it true for genuinely new trackable work/i);
  assert.match(systemPrompt, /including research, debugging, investigation, diagnosis/i);
  assert.doesNotMatch(
    systemPrompt,
    /Keep `createTask` false for ordinary chats, questions/i
  );
});

test('Root agent prompt describes Aglit product capabilities', () => {
  assert.match(systemPrompt, /## Aglit Capabilities/);
  assert.match(systemPrompt, /Anywhere Access/);
  assert.match(systemPrompt, /Web and mobile are the primary product surfaces/);
  assert.match(systemPrompt, /Google Workspace/);
});

test('Root agent exposes reviewable design artifacts', () => {
  assert.ok(ROOT_AGENT.designArtifacts?.some(artifact => artifact.kind === 'document'));
  assert.ok(ROOT_AGENT.designArtifacts?.some(artifact => artifact.kind === 'diagram'));
  assert.ok(
    ROOT_AGENT.designArtifacts?.every(
      artifact => Boolean(artifact.url?.trim()) || Boolean(artifact.content?.trim())
    )
  );
});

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
  assert.match(systemPrompt, /Be proactive about environment recovery/i);
  assert.match(systemPrompt, /Never approve your own pending tool executions/i);
});

test('Root agent requires causal fixes instead of containment-only band-aids', () => {
  assert.match(systemPrompt, /Fix root causes, not symptoms/i);
  assert.match(systemPrompt, /never completion by itself/i);
  assert.match(systemPrompt, /identify the owning causal boundary/i);
  assert.match(systemPrompt, /add a focused regression test for the exact failure mode/i);
  assert.match(systemPrompt, /fix the shared system invariant/i);
  assert.match(systemPrompt, /ambiguous destructive file mutations as invalid input/i);
  assert.match(systemPrompt, /optimistic-concurrency hashes/i);
  assert.match(systemPrompt, /partial historical event into replacement file content/i);
});

test('Root agent uses the canonical p1_chat parameter spelling', () => {
  assert.match(
    systemPrompt,
    /canonical snake_case parameters exactly as advertised by its schema/i
  );
  assert.match(systemPrompt, /including an explicit `session_id`/i);
  assert.doesNotMatch(systemPrompt, /supported `sessionId` alias/i);
});

test('Root agent prompt requires proof for visible bugfix and stream validation work', () => {
  assert.match(systemPrompt, /For bug fixes, UI\/runtime repairs/i);
  assert.match(systemPrompt, /treat proof as required before calling `respond_to_user`/i);
  assert.match(
    systemPrompt,
    /If a hint names proof, screenshots, artifacts, validation, or evidence/i
  );
  assert.match(systemPrompt, /random screenshots, or synthetic screenshots/i);
  assert.match(systemPrompt, /For mobile and stream regressions/i);
  assert.match(systemPrompt, /component-only proof/i);
});

test('Root agent prompt requires completed todos to be marked done with proof immediately', () => {
  assert.match(
    systemPrompt,
    /Mark each todo done with `p1_todo` `action: "mark_done"` immediately/i
  );
  assert.match(systemPrompt, /exact inspected `proof\.imageAssetUri`/i);
  assert.match(systemPrompt, /Do not leave completed work pending until the final response/i);
});

test('Root agent prompt keeps repairable blockers unresolved', () => {
  assert.match(systemPrompt, /Never mark or accept a todo as `not_possible`/i);
  assert.match(systemPrompt, /permission, deployment, authentication, transport, tool, runtime/i);
  assert.match(
    systemPrompt,
    /Rewording a transient or repairable blocker does not make it permanent/i
  );
  assert.match(
    systemPrompt,
    /reject completion if required implementation, deployment, or proof todos were cancelled/i
  );
  assert.match(systemPrompt, /deterministic proof ladder/i);
  assert.match(systemPrompt, /shared local development runtime/i);
  assert.match(systemPrompt, /validate the same behavior in the real local product UI/i);
  assert.match(systemPrompt, /deploy the validated change/i);
  assert.match(systemPrompt, /retry production proof/i);
  assert.match(systemPrompt, /new credential, MFA, CAPTCHA, or physical\/external approval/i);
});

test('Root agent delegation prompt inherits provider settings by default', () => {
  assert.match(systemPrompt, /Omit provider\/model arguments by default/i);
  assert.match(systemPrompt, /inherits the target agent's configured provider settings/i);
  assert.match(systemPrompt, /pass provider\/model only when the user explicitly asks/i);
  assert.doesNotMatch(systemPrompt, /Prefer `provider: "aglit"`/i);
});

test('Root agent prompt foregrounds the exact blocked input surface before asking the user', () => {
  assert.match(
    systemPrompt,
    /before requesting a genuinely unavailable credential, MFA code, CAPTCHA/i
  );
  assert.match(
    systemPrompt,
    /foreground the exact browser tab, native dialog, app window, or device stream/i
  );
  assert.match(systemPrompt, /focus the intended input control/i);
  assert.match(systemPrompt, /Do not leave the user hunting for the blocked surface/i);
});

test('Root agent prompt keeps architecture documentation current during implementation', () => {
  assert.match(
    systemPrompt,
    /update the relevant versioned documentation while the work is still in progress/i
  );
  assert.match(systemPrompt, /architecture or sequence diagram/i);
  assert.match(
    systemPrompt,
    /multi-service flow, security boundary, state transition, or failure recovery path/i
  );
  assert.match(systemPrompt, /not an optional final cleanup step/i);
});

test('Root agent completion requires authenticated real-feature proof and applicable diagrams', () => {
  assert.match(
    systemPrompt,
    /Do not mark a feature task complete until the changed feature itself has been exercised/i
  );
  assert.match(systemPrompt, /real authenticated product path/i);
  assert.match(systemPrompt, /browser, terminal, desktop, mobile, API, MCP/i);
  assert.match(systemPrompt, /fixture\/component pages, static reproductions/i);
  assert.match(systemPrompt, /concrete user-visible or persisted-system proof/i);
  assert.match(systemPrompt, /architecture\/sequence\/flow diagrams/i);
  assert.match(systemPrompt, /keep validation and documentation todos unresolved/i);
});

test('Root agent delegates managed-device and production regressions to Agle with proof', () => {
  assert.match(
    systemPrompt,
    /managed-device issues, deploy verification, or app\.aglit\.ai behavior/i
  );
  assert.match(systemPrompt, /delegate the repair and verification run to Agle first/i);
  assert.match(systemPrompt, /Monitor Agle's evidence/i);
  assert.match(
    systemPrompt,
    /changed files or artifacts when applicable, exact commands or actions run/i
  );
});

test('Root agent keeps computer workflows in the existing checkout', () => {
  assert.match(systemPrompt, /Computer Workflow Repository Safety/);
  assert.match(systemPrompt, /work only in the existing checkout selected for the task/i);
  assert.match(systemPrompt, /Never create or reuse a git worktree, clone, alternate checkout/i);
  assert.match(systemPrompt, /A request to make a branch or PR is not permission/i);
  assert.match(systemPrompt, /never repoint or share node_modules across checkouts/i);
});

test('Root agent prefixes task-backed conventional commits with the public ticket', () => {
  assert.match(systemPrompt, /conventional commit subject/i);
  assert.match(systemPrompt, /leading bracketed prefix/i);
  assert.match(systemPrompt, /\[AGLE-123\] fix\(stream\): recover stalled input/i);
  assert.match(systemPrompt, /canonical workspace Task record/i);
  assert.match(systemPrompt, /never invent, guess, or substitute an internal task UUID/i);
  assert.match(systemPrompt, /without a ticket prefix/i);
});

test('Root agent unlocks a managed physical iPhone before asking the user', () => {
  assert.match(systemPrompt, /physical-iPhone work finds the device locked/i);
  assert.match(systemPrompt, /Call `p1_passwords` without a provider/i);
  assert.match(systemPrompt, /`p1_iphone` with `action: "unlock"`/i);
  assert.match(systemPrompt, /Never expose the passcode/i);
  assert.match(systemPrompt, /Ask the user only if no managed passcode is configured/i);
});

test('Background agents request clarification instead of pretending a blocker is final', () => {
  assert.match(systemPrompt, /`p1_system request_clarification` only when truly blocked/i);
  assert.match(systemPrompt, /Never mark or accept a todo as `not_possible` merely because/i);
  assert.match(systemPrompt, /keep the todo unresolved, add diagnosis\/recovery todos/i);
});

test('Root agent image-to-3D workflow prefers provider-native imagegen over ChatGPT cleanup', () => {
  assert.match(systemPrompt, /IMAGE-TO-3D model workflow order/i);
  assert.match(systemPrompt, /native `imagegen` skill/i);
  assert.match(systemPrompt, /not an Aglit MCP tool/i);
  assert.match(systemPrompt, /Only fall back to `custom_web_chatgpt` image editing/i);
  assert.doesNotMatch(systemPrompt, /Use `custom_web_chatgpt` first to clean the source image/i);
  assert.doesNotMatch(systemPrompt, /skip ChatGPT cleanup/i);
});

test('Root agent image-to-3D workflow has deterministic managed-session verification rules', () => {
  assert.match(systemPrompt, /finished 3D model itself/i);
  assert.match(systemPrompt, /Do not use the 2D source, cleanup, reference, or texture image/i);
  assert.match(systemPrompt, /`meshy_image_to_3d`/i);
  assert.match(
    systemPrompt,
    /legacy UI draft actions `create_3d_from_image` or `texture_with_images`/i
  );
  assert.match(systemPrompt, /`should_texture: true`/i);
  assert.match(systemPrompt, /`enable_pbr: true`/i);
  assert.match(systemPrompt, /`target_formats: \["glb"\]`/i);
  assert.match(systemPrompt, /`meshy_retexture`/i);
  assert.match(systemPrompt, /`meshy_get_task_status`/i);
  assert.match(systemPrompt, /`open_asset`/i);
  assert.match(
    systemPrompt,
    /Final proof for a 3D-model request must show the generated 3D model itself/i
  );
  assert.match(
    systemPrompt,
    /source image, imagegen output, ChatGPT cleanup image, or texture\/reference image is intermediate proof only/i
  );
  assert.match(systemPrompt, /downloaded non-empty GLB\/STL\/OBJ artifact/i);
  assert.match(systemPrompt, /only after one concrete attempt to capture a model preview\/render/i);
  assert.match(systemPrompt, /do not start a localhost HTTP server/i);
  assert.match(systemPrompt, /file:\/\/` preview/i);
  assert.match(systemPrompt, /finish the response with the model artifact/i);
  assert.match(systemPrompt, /API-backed path/i);
  assert.match(systemPrompt, /succeeded task with GLB\/model URLs/i);
});

test('Root agent prompt scores reversible Google workspace edits below approval threshold', () => {
  assert.match(
    systemPrompt,
    /Score reversible Google Docs\/Sheets\/Slides document creation and content edits as moderate risk/i
  );
  assert.match(systemPrompt, /Creating a new spreadsheet/i);
  assert.match(systemPrompt, /entering known credentials into an expected login form/i);
  assert.match(systemPrompt, /Inputting known credentials, verification codes, account names/i);
  assert.match(systemPrompt, /use `p1_passwords` to retrieve configured credentials/i);
  assert.match(systemPrompt, /never include it in messages, tool reasons/i);
  assert.match(systemPrompt, /sharing externally/i);
  assert.match(systemPrompt, /buying products\/checkout/i);
});
