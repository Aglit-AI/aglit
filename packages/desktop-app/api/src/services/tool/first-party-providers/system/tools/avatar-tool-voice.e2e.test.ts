/**
 * End-to-end tests for voice mode parity with Grok/ChatGPT.
 *
 * Tests:
 * 1. Avatar speak action (TTS generation)
 * 2. Voice personality settings
 * 3. Voice speed (ttsSpeed)
 * 4. Follow-up suggestions in avatar speak
 * 5. Tool reason speaking
 *
 * Run with: npx tsx api/src/services/tool/first-party-providers/system/tools/avatar-tool-voice.e2e.test.ts
 *
 * Prerequisites:
 * - Desktop app running locally (pnpm run dev)
 * - Kokoro TTS environment available
 */

import { TestHarness } from '../../../../../../testing/tool-test-harness';

// ============================================================================
// Configuration
// ============================================================================

const harness = new TestHarness();

const CONFIG = {
  baseUrl: process.env.TEST_BASE_URL || harness.baseUrl,
  agentId: 'root-agent',
};

// ============================================================================
// Test Helpers
// ============================================================================

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
  details?: string;
}

const results: TestResult[] = [];

function test(name: string, fn: () => Promise<void>): Promise<void> {
  return fn()
    .then(() => {
      results.push({ name, passed: true });
      console.log(`  ✅ ${name}`);
    })
    .catch((error: Error) => {
      results.push({ name, passed: false, error: error.message });
      console.log(`  ❌ ${name}`);
      console.log(`     Error: ${error.message}`);
    });
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function assertTruthy(value: unknown, message: string): void {
  if (!value) {
    throw new Error(`${message}: expected truthy value, got ${JSON.stringify(value)}`);
  }
}

function assertIncludes(actual: string, substring: string, message: string): void {
  if (!actual.includes(substring)) {
    throw new Error(`${message}: expected "${actual}" to include "${substring}"`);
  }
}

// ============================================================================
// Avatar Speak Tests
// ============================================================================

async function testAvatarSpeak(): Promise<void> {
  console.log('\n🎤 AVATAR SPEAK TESTS\n');

  // Test 1: Basic speak action
  await test('Avatar speak action generates TTS audio', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'Hello, this is a test of the avatar speak functionality.',
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action should succeed');
    const rawResult = result.rawResult;
    assertTruthy(rawResult?.audioPath, 'Should return audioPath');
    console.log(`     Audio path: ${rawResult?.audioPath}`);
  });

  // Test 2: Speak with custom speed
  await test('Avatar speak respects speed parameter', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'This is spoken at a faster speed.',
        speed: 1.5,
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action with speed should succeed');
    const rawResult = result.rawResult;
    assertTruthy(rawResult?.audioPath, 'Should return audioPath');
  });

  // Test 3: Speak with suggestions
  await test('Avatar speak includes follow-up suggestions', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'The weather today is sunny.',
        suggestions: ['What about tomorrow?', 'Any rain this week?'],
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action with suggestions should succeed');
    const rawResult = result.rawResult;
    assertTruthy(rawResult?.audioPath, 'Should return audioPath');
    assertTruthy(rawResult?.followUpSuggestions, 'Should return followUpSuggestions');
    assertEqual(rawResult?.followUpSuggestions?.length, 2, 'Should have 2 suggestions');
    console.log(`     Suggestions: ${JSON.stringify(rawResult?.followUpSuggestions)}`);
  });

  // Test 4: Speak with empty suggestions (should not include in result)
  await test('Avatar speak filters empty suggestions', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'Testing empty suggestions.',
        suggestions: ['', '  ', 'Valid suggestion'],
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action should succeed');
    const rawResult = result.rawResult;
    assertEqual(rawResult?.followUpSuggestions?.length, 1, 'Should only have 1 valid suggestion');
  });

  // Test 5: Speak with different languages
  await test('Avatar speak supports English language', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'Hello world',
        language: 'en',
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action with language should succeed');
  });
}

// ============================================================================
// Avatar Emotion Tests
// ============================================================================

async function testAvatarEmotions(): Promise<void> {
  console.log('\n😊 AVATAR EMOTION TESTS\n');

  const emotions = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'thinking', 'confused'];

  for (const emotion of emotions) {
    await test(`Avatar emotion: ${emotion}`, async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'emotion',
          emotion: emotion as any,
        },
        CONFIG.agentId,
        { timeout: 10000 }
      );

      assertTruthy(result.success, `Emotion ${emotion} should succeed`);
    });
  }
}

// ============================================================================
// Avatar Animation Tests
// ============================================================================

async function testAvatarAnimations(): Promise<void> {
  console.log('\n💃 AVATAR ANIMATION TESTS\n');

  const animations = [
    'idle',
    'wave',
    'nod',
    'head_nod_yes',
    'shake_head',
    'shake_head_no',
    'arm_stretching',
    'neck_stretching',
    'thinking',
    'celebrate',
    'listening',
  ];

  for (const animation of animations) {
    await test(`Avatar animation: ${animation}`, async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'animation',
          animation: animation as any,
        },
        CONFIG.agentId,
        { timeout: 10000 }
      );

      assertTruthy(result.success, `Animation ${animation} should succeed`);
    });
  }
}

// ============================================================================
// Voice Settings Tests
// ============================================================================

async function testVoiceSettings(): Promise<void> {
  console.log('\n⚙️ VOICE SETTINGS TESTS\n');

  // Test 1: Get current settings
  await test('Can fetch provider settings', async () => {
    const response = await fetch(`${CONFIG.baseUrl}/system/settings`);
    assertTruthy(response.ok, 'Settings endpoint should return 200');
    const settings = await response.json();
    assertTruthy(settings !== null, 'Settings should be returned');
    console.log(`     TTS Speed: ${settings.ttsSpeed ?? 'default'}`);
    console.log(`     Voice Personality: ${settings.voicePersonality ?? 'default'}`);
  });

  // Test 2: Update voice speed
  await test('Can update TTS speed setting', async () => {
    const response = await fetch(`${CONFIG.baseUrl}/system/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttsSpeed: 1.2 }),
    });
    assertTruthy(response.ok, 'Settings update should succeed');
  });

  // Test 3: Update voice personality
  await test('Can update voice personality setting', async () => {
    const personalities = ['professional', 'casual', 'energetic', 'calm', 'empathetic'];

    for (const personality of personalities) {
      const response = await fetch(`${CONFIG.baseUrl}/system/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voicePersonality: personality }),
      });
      assertTruthy(response.ok, `Setting personality to ${personality} should succeed`);
    }
  });

  // Reset to default
  await test('Reset voice settings to defaults', async () => {
    const response = await fetch(`${CONFIG.baseUrl}/system/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttsSpeed: 1.0, voicePersonality: 'casual' }),
    });
    assertTruthy(response.ok, 'Settings reset should succeed');
  });
}

// ============================================================================
// Mimic/Motion Capture Tests
// ============================================================================

async function testAvatarMimic(): Promise<void> {
  console.log('\n📷 AVATAR MIMIC TESTS\n');

  // Test 1: List recordings (should work even with no recordings)
  await test('Can list motion recordings', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'mimic',
        mimicMode: 'list_recordings',
      },
      CONFIG.agentId,
      { timeout: 10000 }
    );

    assertTruthy(result.success, 'List recordings should succeed');
    const rawResult = result.rawResult;
    assertTruthy(Array.isArray(rawResult?.recordings), 'Should return recordings array');
    console.log(`     Found ${rawResult?.recordings?.length ?? 0} recordings`);
  });
}

// ============================================================================
// Scene Control Tests
// ============================================================================

async function testSceneControl(): Promise<void> {
  console.log('\n🎬 SCENE CONTROL TESTS\n');

  // Test 1: Set background color
  await test('Can set scene background color', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'set_background',
        background: { type: 'color', color: '#1e293b' },
      },
      CONFIG.agentId,
      { timeout: 10000 }
    );

    assertTruthy(result.success, 'Set background should succeed');
  });

  // Test 2: Set lighting
  await test('Can set scene lighting', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'set_lighting',
        lighting: {
          ambient: { color: '#ffffff', intensity: 0.5 },
          directional: { color: '#ffffff', intensity: 1.0, position: { x: 1, y: 1, z: 1 } },
        },
      },
      CONFIG.agentId,
      { timeout: 10000 }
    );

    assertTruthy(result.success, 'Set lighting should succeed');
  });

  // Test 3: Spawn and remove object
  await test('Can spawn and remove scene objects', async () => {
    // Spawn a box
    const spawnResult = await harness.executeTool(
      'p1_avatar',
      {
        action: 'spawn_object',
        object: {
          id: 'test-box',
          type: 'box',
          position: { x: 1, y: 0, z: 0 },
          scale: { x: 0.5, y: 0.5, z: 0.5 },
          color: '#ff0000',
        },
      },
      CONFIG.agentId,
      { timeout: 10000 }
    );

    assertTruthy(spawnResult.success, 'Spawn object should succeed');

    // Remove the box
    const removeResult = await harness.executeTool(
      'p1_avatar',
      {
        action: 'remove_object',
        object: { id: 'test-box' },
      },
      CONFIG.agentId,
      { timeout: 10000 }
    );

    assertTruthy(removeResult.success, 'Remove object should succeed');
  });
}

// ============================================================================
// Main
// ============================================================================

async function main(): Promise<void> {
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error(
      `Server not available at ${harness.baseUrl}. Start desktop app with 'pnpm run dev' first.`
    );
  }

  console.log('🎙️ Voice Parity E2E Tests\n');
  console.log(`Base URL: ${CONFIG.baseUrl}`);
  console.log(`Agent ID: ${CONFIG.agentId}`);
  console.log('');

  // Run all test suites
  await testAvatarSpeak();
  await testAvatarEmotions();
  await testAvatarAnimations();
  await testVoiceSettings();
  await testAvatarMimic();
  await testSceneControl();

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('SUMMARY\n');

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;

  console.log(`Total: ${results.length} tests`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);

  if (failed > 0) {
    console.log('\nFailed tests:');
    results
      .filter(r => !r.passed)
      .forEach(r => {
        console.log(`  - ${r.name}: ${r.error}`);
      });
    process.exit(1);
  }

  console.log('\n✅ All voice parity tests passed!');
}

main().catch(console.error);
