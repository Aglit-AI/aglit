import test from 'node:test';
import assert from 'node:assert/strict';

import { MYRA_PERSONALIZATION_AGENT } from './myra-personalization';

const prompt = MYRA_PERSONALIZATION_AGENT.systemPrompt ?? '';

test('Myra uses first-party tooling and excludes retired custom tools', () => {
  const toolIds = MYRA_PERSONALIZATION_AGENT.toolIds ?? [];
  assert.ok(toolIds.includes('p1_system'));
  assert.ok(toolIds.includes('p1_file'));
  assert.ok(!toolIds.some(id => id === 'p1_custom' || id.startsWith('custom_')));
  assert.doesNotMatch(prompt, /custom_web_|custom_myra_/);
});

test('Myra prompt stays task-agnostic while preserving core creative scope', () => {
  assert.doesNotMatch(prompt, /Daily personalization contract:/);
  assert.doesNotMatch(prompt, /exactly 4 high-quality image backgrounds/);
  assert.doesNotMatch(prompt, /exactly 1 animated\/video background/);
  assert.match(prompt, /Use supported provider-native image generation and editing tools/);
  assert.match(prompt, /Generate personalized music using Spotify/);
  assert.match(prompt, /Scheduled\/on-demand task messages may define exact output counts/);
});

test('Myra prompt includes explicit social publish follow-up guidance', () => {
  assert.match(prompt, /Publish next/);
  assert.match(prompt, /Instagram, TikTok, LinkedIn, Facebook, Threads, Reddit, YouTube/);
  assert.match(prompt, /Do not claim GraphQL posting support/);
});

test('Myra prompt keeps sensitive photo restrictions', () => {
  assert.match(prompt, /Sensitive content restrictions \(strict\):/);
  assert.match(prompt, /nudity, sexual content, funerals, memorials, medical scenes/);
  assert.match(prompt, /If a photo is ambiguous or potentially sensitive, skip it/);
});

test('Myra requires source photo linkage when saving backgrounds', () => {
  assert.match(prompt, /originalPhotoFilePath/);
  assert.match(prompt, /exact source photo path/);
});

test('Myra requires named style transformations and bans default/random fallback images', () => {
  assert.match(prompt, /Transformation style requirements \(strict\):/);
  assert.match(prompt, /Choose a named art style/);
  assert.match(prompt, /anime, Van Gogh impressionist/);
  assert.match(prompt, /Save\/use only the transformed generated output file/);
  assert.match(prompt, /Never save\/use a default placeholder image, random stock-style output/);
});

test('Myra prompt requires explicit image and audio quality verification before save/publish', () => {
  assert.match(
    prompt,
    /Before saving or publishing any generated image, inspect the exact output file with p1_file action="view"/
  );
  assert.match(
    prompt,
    /Before saving or publishing any generated song\/audio, run p1_system with action="transcribe_audio"/
  );
  assert.match(prompt, /If not, regenerate/);
});

test('Myra allows the canonical p1_system transcription action for QA', () => {
  const systemContext = MYRA_PERSONALIZATION_AGENT.toolIdToAgentSpecificToolContext?.p1_system;
  const actions = systemContext?.allowedActions ?? [];
  assert.ok(systemContext);
  assert.ok(actions.includes('transcribe_audio'));
  assert.ok(!actions.includes('create'));
});

test('Myra browser context still allows view assets/download while blocking execute_javascript', () => {
  const browserContext = MYRA_PERSONALIZATION_AGENT.toolIdToAgentSpecificToolContext?.p1_browser;
  const actions = browserContext?.allowedActions ?? [];

  assert.ok(actions.includes('view_assets'));
  assert.ok(actions.includes('download_file'));
  assert.ok(!actions.includes('execute_javascript'));
});
