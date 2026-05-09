import test from 'node:test';
import assert from 'node:assert/strict';

import { MYRA_PERSONALIZATION_AGENT } from './myra-personalization';

const prompt = MYRA_PERSONALIZATION_AGENT.systemPrompt ?? '';

test('Myra focuses on image/music tooling and social publish tooling, while excluding news tooling', () => {
  const toolIds = MYRA_PERSONALIZATION_AGENT.toolIds ?? [];
  assert.ok(toolIds.includes('custom_web_chatgpt'));
  assert.ok(toolIds.includes('custom_web_gemini'));
  assert.ok(toolIds.includes('custom_web_grok'));
  assert.ok(toolIds.includes('custom_web_suno'));
  assert.ok(toolIds.includes('custom_myra_random_art_style'));
  assert.ok(toolIds.includes('custom_web_instagram'));
  assert.ok(toolIds.includes('custom_web_tiktok'));
  assert.ok(toolIds.includes('custom_web_linkedin'));
  assert.ok(toolIds.includes('custom_web_facebook'));
  assert.ok(toolIds.includes('custom_web_threads'));
  assert.ok(toolIds.includes('custom_web_reddit'));
  assert.ok(toolIds.includes('custom_web_youtube'));
  assert.ok(toolIds.includes('custom_spotify'));
  assert.ok(toolIds.includes('p1_office'));

  assert.ok(!toolIds.includes('custom_web_foxnews'));
  assert.ok(!toolIds.includes('custom_web_cnn'));
  assert.ok(!toolIds.includes('custom_web_reuters'));
  assert.ok(!toolIds.includes('custom_web_nytimes'));
  assert.ok(!toolIds.includes('custom_web_weather'));
  assert.ok(!toolIds.includes('custom_web_yelp'));
  assert.ok(!toolIds.includes('custom_web_doordash'));
});

test('Myra prompt stays task-agnostic while preserving core creative scope', () => {
  assert.doesNotMatch(prompt, /Daily personalization contract:/);
  assert.doesNotMatch(prompt, /exactly 4 high-quality image backgrounds/);
  assert.doesNotMatch(prompt, /exactly 1 animated\/video background/);
  assert.match(prompt, /Prefer ChatGPT first for still-image generation\/editing/);
  assert.match(prompt, /Generate personalized music using Spotify/);
  assert.match(prompt, /Scheduled\/on-demand task messages may define exact output counts/);
});

test('Myra prompt includes explicit social publish follow-up guidance', () => {
  assert.match(prompt, /Publish next/);
  assert.match(prompt, /Instagram, TikTok, LinkedIn, Facebook, Threads, Reddit, YouTube/);
  assert.match(prompt, /custom_web_tiktok action="create_post"/);
  assert.match(prompt, /custom_web_reddit action="open_subreddit" or action="search"/);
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
  assert.match(prompt, /call custom_myra_random_art_style/);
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
    /Before saving or publishing any generated song\/audio, run p1_office with tool="transcribe" and action="file"/
  );
  assert.match(prompt, /If not, regenerate/);
});

test('Myra includes context for the random art style custom tool', () => {
  const toolContext =
    MYRA_PERSONALIZATION_AGENT.toolIdToAgentSpecificToolContext?.custom_myra_random_art_style;
  assert.ok(toolContext);
  assert.match(String(toolContext?.customDescription ?? ''), /pick a random style/i);
});

test('Myra Spotify context allows most-played listing action', () => {
  const spotifyContext =
    MYRA_PERSONALIZATION_AGENT.toolIdToAgentSpecificToolContext?.custom_spotify;
  const actions = spotifyContext?.allowedActions ?? [];
  assert.ok(spotifyContext);
  assert.ok(actions.includes('list_most_played_songs'));
});

test('Myra prompt enforces explicit ChatGPT/Gemini and Suno action usage', () => {
  assert.match(
    prompt,
    /For custom_web_chatgpt and custom_web_gemini still-image work, use action="send_message"/
  );
  assert.match(prompt, /For custom_web_suno song generation, use action="send_message"/);
  assert.match(prompt, /Do not use action="generate"/);
});

test('Myra restricts p1_office usage to transcription file action for QA', () => {
  const officeContext = MYRA_PERSONALIZATION_AGENT.toolIdToAgentSpecificToolContext?.p1_office;
  const actions = officeContext?.allowedActions ?? [];
  assert.ok(officeContext);
  assert.ok(actions.includes('file'));
  assert.ok(!actions.includes('create'));
});

test('Myra browser context still allows view assets/download while blocking execute_javascript', () => {
  const browserContext = MYRA_PERSONALIZATION_AGENT.toolIdToAgentSpecificToolContext?.p1_browser;
  const actions = browserContext?.allowedActions ?? [];

  assert.ok(actions.includes('view_assets'));
  assert.ok(actions.includes('download_file'));
  assert.ok(!actions.includes('execute_javascript'));
});
