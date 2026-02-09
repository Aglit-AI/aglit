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

import { TestHarness } from '@aglit-ai/testing';
import fs from 'fs';
import path from 'path';

import { PathManager } from '../../../../../utils/path-manager';

// ============================================================================
// Configuration
// ============================================================================

const harness = new TestHarness();

// Don't capture harness.baseUrl at module load time; the harness can resolve
// localhost vs 127.0.0.1 based on the environment.
const CONFIG = {
  agentId: 'root-agent',
};

function getBaseUrl(): string {
  return process.env.TEST_BASE_URL || harness.baseUrl;
}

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

async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  options?: { timeoutMs?: number; pollMs?: number }
): Promise<void> {
  const timeoutMs = options?.timeoutMs ?? 4000;
  const pollMs = options?.pollMs ?? 100;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await condition()) return;
    await sleep(pollMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function axisAngleToQuat(
  axis: { x: number; y: number; z: number },
  angleRad: number
): [number, number, number, number] {
  const half = angleRad / 2;
  const s = Math.sin(half);
  const c = Math.cos(half);
  return [axis.x * s, axis.y * s, axis.z * s, c];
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
        // Force file mode so we can assert on a stable audioPath even when voice WS is active.
        force_file: true,
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action should succeed');
    const metaResult = result.rawResult?._meta?.result;
    assertTruthy(metaResult?.audioPath, 'Should return audioPath');
    console.log(`     Audio path: ${metaResult?.audioPath}`);
  });

  // Test 2: Speak with custom speed
  await test('Avatar speak respects speed parameter', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'This is spoken at a faster speed.',
        speed: 1.5,
        force_file: true,
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action with speed should succeed');
    const metaResult = result.rawResult?._meta?.result;
    assertTruthy(metaResult?.audioPath, 'Should return audioPath');
  });

  // Test 3: Speak with suggestions
  await test('Avatar speak includes follow-up suggestions', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'The weather today is sunny.',
        suggestions: ['What about tomorrow?', 'Any rain this week?'],
        force_file: true,
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action with suggestions should succeed');
    const metaResult = result.rawResult?._meta?.result;
    assertTruthy(metaResult?.audioPath, 'Should return audioPath');
    assertTruthy(metaResult?.followUpSuggestions, 'Should return followUpSuggestions');
    assertEqual(metaResult?.followUpSuggestions?.length, 2, 'Should have 2 suggestions');
    console.log(`     Suggestions: ${JSON.stringify(metaResult?.followUpSuggestions)}`);
  });

  // Test 4: Speak with empty suggestions (should not include in result)
  await test('Avatar speak filters empty suggestions', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'Testing empty suggestions.',
        suggestions: ['', '  ', 'Valid suggestion'],
        force_file: true,
      },
      CONFIG.agentId,
      { timeout: 30000 }
    );

    assertTruthy(result.success, 'Speak action should succeed');
    const metaResult = result.rawResult?._meta?.result;
    assertEqual(metaResult?.followUpSuggestions?.length, 1, 'Should only have 1 valid suggestion');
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
// Look-At Capture Tests
// ============================================================================

async function testAvatarLookAtCapture(): Promise<void> {
  console.log('\n👀 AVATAR LOOK-AT + CAPTURE TESTS\n');

  await test('look_at can capture a screenshot from avatar POV', async () => {
    const sessionId = `e2e-avatar-lookat-${Date.now()}`;
    const userDataPath = PathManager.getUserDataPath();

    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'look_at',
        target: { x: 0, y: 1.0, z: -1.2 },
        capture: true,
        captureMode: 'avatar_pov',
        captureWidth: 640,
        captureHeight: 360,
      } as any,
      CONFIG.agentId,
      { timeout: 20000, sessionId }
    );

    assertTruthy(result.success, 'look_at should succeed');
    const metaResult = result.rawResult?._meta?.result;
    const capturePath = metaResult?.capturePath as string | undefined;
    assertTruthy(typeof capturePath === 'string', 'Should return capturePath');
    assertTruthy(
      capturePath!.startsWith('/session-assets/'),
      'capturePath should be /session-assets/... path'
    );

    // Verify the captured PNG exists on disk.
    const parts = capturePath!.split('/').filter(Boolean);
    // /session-assets/{agentId}/{sessionId}/{...}
    assertTruthy(parts.length >= 5, 'capturePath should have at least 5 segments');
    const fileName = parts[parts.length - 1]!;
    const localPath = path.join(
      userDataPath,
      'agents',
      CONFIG.agentId,
      'sessions',
      sessionId,
      'artifacts',
      'captures',
      fileName
    );
    await waitFor(() => fs.existsSync(localPath), { timeoutMs: 8000, pollMs: 150 });
  });
}

// ============================================================================
// Walk-To Tests
// ============================================================================

async function testAvatarWalkTo(): Promise<void> {
  console.log('\n🚶 AVATAR WALK-TO TESTS\n');

  await test('Avatar can accept walk_to target coordinates', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'walk_to' as any,
        target: { x: 0.4, y: 0, z: -0.6 },
      } as any,
      CONFIG.agentId,
      { timeout: 10000 }
    );
    assertTruthy(result.success, 'walk_to should succeed');
  });
}

// ============================================================================
// Voice Settings Tests
// ============================================================================

async function testVoiceSettings(): Promise<void> {
  console.log('\n⚙️ VOICE SETTINGS TESTS\n');

  // Test 1: Get current settings
  await test('Can fetch provider settings', async () => {
    const response = await fetch(`${getBaseUrl()}/system/settings`);
    assertTruthy(response.ok, 'Settings endpoint should return 200');
    const settings = await response.json();
    assertTruthy(settings !== null, 'Settings should be returned');
    const providerSettings = settings?.settings?.providerSettings ?? {};
    console.log(`     TTS Speed: ${providerSettings.ttsSpeed ?? 'default'}`);
    console.log(`     Voice Personality: ${providerSettings.voicePersonality ?? 'default'}`);
  });

  // Test 2: Update voice speed
  await test('Can update TTS speed setting', async () => {
    const response = await fetch(`${getBaseUrl()}/system/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerSettings: { ttsSpeed: 1.2 } }),
    });
    assertTruthy(response.ok, 'Settings update should succeed');
  });

  // Test 3: Update voice personality
  await test('Can update voice personality setting', async () => {
    const personalities = ['professional', 'casual', 'energetic', 'calm', 'empathetic'];

    for (const personality of personalities) {
      const response = await fetch(`${getBaseUrl()}/system/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerSettings: { voicePersonality: personality } }),
      });
      assertTruthy(response.ok, `Setting personality to ${personality} should succeed`);
    }
  });

  // Reset to default
  await test('Reset voice settings to defaults', async () => {
    const response = await fetch(`${getBaseUrl()}/system/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerSettings: { ttsSpeed: 1.0, voicePersonality: 'casual' } }),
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
    const metaResult = result.rawResult?._meta?.result;
    assertTruthy(Array.isArray(metaResult?.recordings), 'Should return recordings array');
    console.log(`     Found ${metaResult?.recordings?.length ?? 0} recordings`);
  });

  // Test 2: Import a synthetic recording (integration seam for motion diffusion / offline mocap)
  let importedRecordingId: string | null = null;
  await test('Can import a motion recording payload', async () => {
    const fps = 30;
    const frameCount = 90; // 3s
    const frames = Array.from({ length: frameCount }, (_, i) => {
      const t = (1000 / fps) * i;
      // Simple wave-like motion on leftUpperArm, plus a small jaw open.
      const phase = i / (frameCount - 1);
      const angle = Math.sin(phase * Math.PI * 2) * 0.6;
      return {
        t,
        face: { jawOpen: Math.max(0, Math.sin(phase * Math.PI * 2)) * 0.6 },
        pose: {
          leftUpperArm: axisAngleToQuat({ x: 1, y: 0, z: 0 }, angle),
          leftLowerArm: axisAngleToQuat({ x: 1, y: 0, z: 0 }, angle * 0.7),
          leftHand: axisAngleToQuat({ x: 0, y: 1, z: 0 }, angle * 0.3),
        },
      };
    });

    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'mimic',
        mimicMode: 'import_recording' as any,
        recording: {
          name: 'e2e-synthetic-wave',
          fps,
          frames,
        } as any,
      } as any,
      CONFIG.agentId,
      { timeout: 20000 }
    );

    assertTruthy(result.success, 'Import recording should succeed');
    const metaResult = result.rawResult?._meta?.result;
    assertTruthy(typeof metaResult?.recordingId === 'string', 'Import should return recordingId');
    importedRecordingId = metaResult?.recordingId;
    console.log(`     Imported recording: ${importedRecordingId}`);
  });

  // Test 3: Playback the imported recording (drives VRM via mimic frame stream)
  await test('Can playback an imported recording', async () => {
    assertTruthy(importedRecordingId, 'Should have importedRecordingId from prior test');
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'mimic',
        mimicMode: 'playback',
        recordingId: importedRecordingId!,
      } as any,
      CONFIG.agentId,
      { timeout: 20000 }
    );

    assertTruthy(result.success, 'Playback should succeed');
  });

  // Cleanup: delete imported recording (best-effort)
  await test('Can delete an imported recording', async () => {
    if (!importedRecordingId) return;
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'mimic',
        mimicMode: 'delete_recording',
        recordingId: importedRecordingId,
      } as any,
      CONFIG.agentId,
      { timeout: 20000 }
    );

    assertTruthy(result.success, 'Delete recording should succeed');
  });
}

// ============================================================================
// Scene Control Tests
// ============================================================================

async function testSceneControl(): Promise<void> {
  console.log('\n🎬 SCENE CONTROL TESTS\n');

  const userDataPath = PathManager.getUserDataPath();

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
  await test('Can spawn and remove scene objects (persists sceneState)', async () => {
    // Use a stable sessionId so we can verify persisted sceneState in session-config.json.
    const sessionId = `e2e-avatar-scene-${Date.now()}`;
    const configPath = path.join(
      userDataPath,
      'agents',
      CONFIG.agentId,
      'sessions',
      sessionId,
      'session-config.json'
    );

    // Spawn a "cat box" (3D box textured with a cat image).
    const spawnResult = await harness.executeTool(
      'p1_avatar',
      {
        action: 'spawn_object',
        object: {
          id: 'test-box',
          type: 'box',
          position: { x: 1, y: 0, z: 0 },
          scale: { x: 0.5, y: 0.5, z: 0.5 },
          texture:
            'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3a/Cat03.jpg/512px-Cat03.jpg',
        },
      },
      CONFIG.agentId,
      { timeout: 10000, sessionId }
    );

    assertTruthy(spawnResult.success, 'Spawn object should succeed');

    await waitFor(() => {
      if (!fs.existsSync(configPath)) return false;
      try {
        const raw = fs.readFileSync(configPath, 'utf8');
        const json = JSON.parse(raw);
        const objects = json?.sceneState?.spawnedObjects;
        return Array.isArray(objects) && objects.some((o: any) => o?.id === 'test-box');
      } catch {
        return false;
      }
    });

    // Spawn a small GLB model. The avatar tool should download it into session-assets to avoid CORS.
    const duckUrl =
      'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Models/master/2.0/Duck/glTF-Binary/Duck.glb';
    const spawnModelResult = await harness.executeTool(
      'p1_avatar',
      {
        action: 'spawn_object',
        object: {
          id: 'test-duck',
          type: 'model',
          modelUrl: duckUrl,
          position: { x: -0.8, y: 0, z: -0.5 },
          scale: { x: 0.8, y: 0.8, z: 0.8 },
        },
      },
      CONFIG.agentId,
      { timeout: 20000, sessionId }
    );
    assertTruthy(spawnModelResult.success, 'Spawn GLB model should succeed');
    const duckMeta = spawnModelResult.rawResult?._meta?.result;
    const duckModelUrl = duckMeta?.object?.modelUrl as string | undefined;
    assertTruthy(typeof duckModelUrl === 'string', 'Spawn GLB should return object.modelUrl');
    assertIncludes(
      duckModelUrl!,
      `/session-assets/${encodeURIComponent(CONFIG.agentId)}/${encodeURIComponent(sessionId)}/artifacts/models/`,
      'Spawned GLB should be rewritten into /session-assets'
    );
    assertTruthy(duckModelUrl!.toLowerCase().endsWith('.glb'), 'Spawned GLB should end with .glb');
    const duckFileName = duckModelUrl!.split('/').pop()!;
    const duckLocalPath = path.join(
      userDataPath,
      'agents',
      CONFIG.agentId,
      'sessions',
      sessionId,
      'artifacts',
      'models',
      duckFileName
    );
    await waitFor(() => fs.existsSync(duckLocalPath), { timeoutMs: 8000, pollMs: 150 });

    // Spawn an STL model and verify it is persisted + downloaded to session assets.
    const stlUrl =
      'https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/stl/ascii/slotted_disk.stl';
    const spawnStlResult = await harness.executeTool(
      'p1_avatar',
      {
        action: 'spawn_object',
        object: {
          id: 'test-stl',
          type: 'model',
          modelUrl: stlUrl,
          position: { x: 0.6, y: 0, z: -0.8 },
          scale: { x: 0.01, y: 0.01, z: 0.01 },
          color: '#9CA3AF',
        },
      },
      CONFIG.agentId,
      { timeout: 20000, sessionId }
    );
    assertTruthy(spawnStlResult.success, 'Spawn STL model should succeed');
    const stlMeta = spawnStlResult.rawResult?._meta?.result;
    const stlModelUrl = stlMeta?.object?.modelUrl as string | undefined;
    assertTruthy(typeof stlModelUrl === 'string', 'Spawn STL should return object.modelUrl');
    assertIncludes(
      stlModelUrl!,
      `/session-assets/${encodeURIComponent(CONFIG.agentId)}/${encodeURIComponent(sessionId)}/artifacts/models/`,
      'Spawned STL should be rewritten into /session-assets'
    );
    assertTruthy(stlModelUrl!.toLowerCase().endsWith('.stl'), 'Spawned STL should end with .stl');
    const stlFileName = stlModelUrl!.split('/').pop()!;
    const stlLocalPath = path.join(
      userDataPath,
      'agents',
      CONFIG.agentId,
      'sessions',
      sessionId,
      'artifacts',
      'models',
      stlFileName
    );
    await waitFor(() => fs.existsSync(stlLocalPath), { timeoutMs: 8000, pollMs: 150 });

    // Remove the box
    const removeResult = await harness.executeTool(
      'p1_avatar',
      {
        action: 'remove_object',
        object: { id: 'test-box' },
      },
      CONFIG.agentId,
      { timeout: 10000, sessionId }
    );

    assertTruthy(removeResult.success, 'Remove object should succeed');

    await waitFor(() => {
      if (!fs.existsSync(configPath)) return false;
      try {
        const raw = fs.readFileSync(configPath, 'utf8');
        const json = JSON.parse(raw);
        const objects = json?.sceneState?.spawnedObjects;
        return Array.isArray(objects) && objects.every((o: any) => o?.id !== 'test-box');
      } catch {
        return false;
      }
    });

    // Remove models (best-effort)
    await harness.executeTool(
      'p1_avatar',
      { action: 'remove_object', object: { id: 'test-duck' } },
      CONFIG.agentId,
      { timeout: 10000, sessionId }
    );
    await harness.executeTool(
      'p1_avatar',
      { action: 'remove_object', object: { id: 'test-stl' } },
      CONFIG.agentId,
      { timeout: 10000, sessionId }
    );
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
  console.log(`Base URL: ${getBaseUrl()}`);
  console.log(`Agent ID: ${CONFIG.agentId}`);
  console.log('');

  // Run all test suites
  await testAvatarSpeak();
  await testAvatarEmotions();
  await testAvatarAnimations();
  await testAvatarLookAtCapture();
  await testAvatarWalkTo();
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
