import test from 'node:test';
import assert from 'node:assert/strict';

import { MYRA_PERSONALIZATION_AGENT } from './myra-personalization.js';

const prompt = MYRA_PERSONALIZATION_AGENT.systemPrompt ?? '';

test('Myra enables memory and has p1_memory access', () => {
  assert.equal(MYRA_PERSONALIZATION_AGENT.memoryEnabled, true);
  assert.ok(MYRA_PERSONALIZATION_AGENT.toolIds.includes('p1_memory'));
});

test('Myra allows browser asset inspection and download_file but still blocks execute_javascript', () => {
  const browserContext = MYRA_PERSONALIZATION_AGENT.toolIdToAgentSpecificToolContext?.p1_browser;
  const actions = browserContext?.allowedActions ?? [];

  assert.ok(actions.includes('view_assets'));
  assert.ok(actions.includes('download_file'));
  assert.ok(!actions.includes('execute_javascript'));
});

test('Myra prompt encodes explicit memory-learning for user preferences', () => {
  assert.match(prompt, /Memory learning loop \(required\):/);
  assert.match(prompt, /appId="myra-user-profile"/);
  assert.match(prompt, /p1_memory action="search"/);
  assert.match(prompt, /p1_memory action="list"\/"get" then action="create"\/"update"/);
});

test('Myra prompt encodes sports-team learning and team-first news ranking', () => {
  assert.match(prompt, /favorite sports teams\/leagues/);
  assert.match(prompt, /News personalization priority:/);
  assert.match(prompt, /prioritize team-specific news\/recaps\/schedules\/highlights/);
  assert.match(prompt, /user's primary leagues\/teams first/);
});

test('Myra examples include sports-aware personalization requests', () => {
  const phrases = (MYRA_PERSONALIZATION_AGENT.examplePhrases ?? []).map(example => example.phrase);
  assert.ok(
    phrases.some(phrase => phrase.toLowerCase().includes('favorite sports teams')),
    'Expected at least one sports-team learning example phrase.'
  );
  assert.ok(
    phrases.some(phrase => phrase.toLowerCase().includes('teams first')),
    'Expected at least one team-priority news example phrase.'
  );
});

test('Myra enables prewarm and encodes a direct-media latency override', () => {
  assert.equal(MYRA_PERSONALIZATION_AGENT.prewarmOnStartup, true);
  assert.match(prompt, /Latency benchmark \/ direct-media override:/);
  assert.match(prompt, /Do not call p1_todo, do not call set_chat_title/);
  assert.match(
    prompt,
    /Run provider readiness checks in parallel via `p1_system` action=`execute_tools`/
  );
  assert.match(prompt, /do not follow it with `p1_system wait` or `view_tool_result`/);
  assert.match(prompt, /Final response should be a compact latency summary/);
});

test('Myra prompt hints routing non-music requests to Lucas', () => {
  assert.match(
    prompt,
    /If the user asks for a non-music task, tell them Lucas is the better fit for that request/
  );
});

test('simulated run checks: cold start, sports fan, and mixed-interest profiles are supported', () => {
  const simulatedRuns = [
    {
      name: 'cold_start_profile',
      requiredSignals: [
        'fall back to current-session context and existing personalization heuristics',
      ],
    },
    {
      name: 'sports_fan_profile',
      requiredSignals: [
        'favorite sports teams/leagues',
        'prioritize team-specific news/recaps/schedules/highlights',
      ],
    },
    {
      name: 'mixed_interest_profile',
      requiredSignals: [
        'music tastes',
        'liked shows/creators',
        'celebrities/public figures followed',
        'preferred news topics/outlets',
      ],
    },
  ];

  for (const run of simulatedRuns) {
    for (const signal of run.requiredSignals) {
      assert.ok(
        prompt.includes(signal),
        `Missing required signal "${signal}" for simulated run "${run.name}".`
      );
    }
  }
});
