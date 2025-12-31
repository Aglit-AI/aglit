/**
 * End-to-end tests for avatar customization (appearance modifications).
 *
 * Tests the modify_material action to customize avatar appearance:
 * - Hair color
 * - Eye color
 * - Clothing/outfit color
 *
 * Run with: npx tsx api/src/services/tool/first-party-providers/system/tools/avatar-custom-appearance.e2e.test.ts
 *
 * Prerequisites:
 * - Desktop app running locally (pnpm run dev)
 */

import { TestHarness } from '../../../../../../testing/tool-test-harness';

// ============================================================================
// Configuration
// ============================================================================

const harness = new TestHarness();

const CONFIG = {
  baseUrl: process.env.TEST_BASE_URL || 'http://[::1]:49217',
  sessionPrefix: 'avatar-custom',
};

// Avatar customization colors
const CUSTOM_AVATAR_COLORS = {
  greenHair: '#00FF7F', // Bright spring green
  yellowEyes: '#FFD700', // Gold/yellow
  goldenDress: '#FFD700', // Gold
};

// Common mesh patterns for VRM avatar parts
const MESH_PATTERNS = {
  hair: 'hair',
  eyes: 'eye',
  dress: 'dress',
  outfit: 'outfit',
  clothing: 'cloth',
  body: 'body',
  face: 'face',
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

function assertTruthy(value: unknown, message: string): void {
  if (!value) {
    throw new Error(`${message}: expected truthy value, got ${JSON.stringify(value)}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================================
// Chat Session Helpers
// ============================================================================

interface ChatSession {
  sessionId: string;
  agentId: string;
}

async function initSession(agentId: string): Promise<ChatSession> {
  const response = await fetch(
    `${CONFIG.baseUrl}/agents/${encodeURIComponent(agentId)}/sessions/init`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to init session: ${response.status} ${error}`);
  }

  const data = await response.json();
  return {
    sessionId: data.sessionId,
    agentId,
  };
}

async function setVoiceMode(session: ChatSession, enabled: boolean): Promise<void> {
  const response = await fetch(
    `${CONFIG.baseUrl}/chats/${encodeURIComponent(session.agentId)}/${encodeURIComponent(session.sessionId)}/voice-mode`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voiceMode: enabled }),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to set voice mode: ${response.status} ${error}`);
  }

  console.log(
    `     Voice mode ${enabled ? 'enabled' : 'disabled'} for session ${session.sessionId}`
  );
}

// ============================================================================
// Avatar Customization Tests
// ============================================================================

async function testAvatarCustomization(): Promise<void> {
  console.log('\n🎨 AVATAR CUSTOMIZATION TESTS\n');
  console.log('Creating a custom avatar: Green hair, Yellow eyes, Golden dress\n');

  let session: ChatSession | null = null;
  const agentId = 'root-agent';

  try {
    // Initialize a visible chat session
    await test('Initialize visible chat session', async () => {
      session = await initSession(agentId);
      assertTruthy(session.sessionId, 'Session should have an ID');
      console.log(`     Session ID: ${session.sessionId}`);
      console.log(`     Open the app to watch the avatar transform!`);
    });

    if (!session) return;

    // Enable voice mode for avatar display
    await test('Enable voice mode for avatar display', async () => {
      await setVoiceMode(session!, true);
    });

    // Give the UI a moment to register the session and load the avatar
    await sleep(3000);

    // Test 1: Change hair color to green
    await test('Customize hair color to green', async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'modify_material',
          material: {
            meshPattern: MESH_PATTERNS.hair,
            color: CUSTOM_AVATAR_COLORS.greenHair,
          },
        },
        agentId,
        { sessionId: session!.sessionId }
      );

      console.log(`     Result: ${result.response.substring(0, 200)}`);
      assertTruthy(result.success, 'Hair color modification should succeed');

      // Parse the response to verify
      const rawResult = result.rawResult;
      assertEqual(rawResult?.action, 'modify_material', 'Action should be modify_material');
      console.log(`     ✨ Hair set to spring green (${CUSTOM_AVATAR_COLORS.greenHair})`);
    });

    await sleep(1000);

    // Test 2: Change eye color to yellow
    await test('Customize eye color to yellow', async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'modify_material',
          material: {
            meshPattern: MESH_PATTERNS.eyes,
            color: CUSTOM_AVATAR_COLORS.yellowEyes,
          },
        },
        agentId,
        { sessionId: session!.sessionId }
      );

      console.log(`     Result: ${result.response.substring(0, 200)}`);
      assertTruthy(result.success, 'Eye color modification should succeed');

      const rawResult = result.rawResult;
      assertEqual(rawResult?.action, 'modify_material', 'Action should be modify_material');
      console.log(`     ✨ Eyes set to golden yellow (${CUSTOM_AVATAR_COLORS.yellowEyes})`);
    });

    await sleep(1000);

    // Test 3: Change outfit/dress color to gold
    await test('Customize outfit color to gold', async () => {
      // Try multiple patterns since different VRM models use different naming
      const outfitPatterns = ['dress', 'outfit', 'cloth', 'top', 'shirt', 'skirt'];
      let successCount = 0;

      for (const pattern of outfitPatterns) {
        const result = await harness.executeTool(
          'p1_avatar',
          {
            action: 'modify_material',
            material: {
              meshPattern: pattern,
              color: CUSTOM_AVATAR_COLORS.goldenDress,
            },
          },
          agentId,
          { sessionId: session!.sessionId }
        );

        if (result.success) {
          successCount++;
          console.log(`     Applied gold color to "${pattern}" meshes`);
        }
      }

      assertTruthy(successCount > 0, 'At least one outfit pattern should match');
      console.log(`     ✨ Outfit set to golden (${CUSTOM_AVATAR_COLORS.goldenDress})`);
    });

    await sleep(1000);

    // Test 4: Have the avatar speak about the new look
    await test('Avatar speaks about the new customization', async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'speak',
          text: 'Look at my new style! I have beautiful green hair, sparkling yellow eyes, and a gorgeous golden dress. I feel fabulous!',
        },
        agentId,
        { sessionId: session!.sessionId }
      );

      console.log(`     Result: ${result.response.substring(0, 200)}`);
      assertTruthy(result.success, 'Speak action should succeed');

      const rawResult = result.rawResult;
      assertTruthy(rawResult?.audioPath, 'Should have generated audio');
      console.log(`     🔊 Avatar speaking about the new look`);
    });

    await sleep(2000);

    // Test 5: Express happiness emotion
    await test('Avatar expresses happiness with new look', async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'emotion',
          emotion: 'happy',
        },
        agentId,
        { sessionId: session!.sessionId }
      );

      console.log(`     Result: ${result.response.substring(0, 200)}`);
      assertTruthy(result.success, 'Emotion action should succeed');
      console.log(`     😊 Avatar expressing happiness`);
    });

    await sleep(1000);

    // Test 6: Play celebrate animation
    await test('Avatar celebrates the transformation', async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'animation',
          animation: 'celebrate',
        },
        agentId,
        { sessionId: session!.sessionId }
      );

      console.log(`     Result: ${result.response.substring(0, 200)}`);
      assertTruthy(result.success, 'Animation action should succeed');
      console.log(`     🎉 Avatar celebrating!`);
    });

    console.log('\n     === Avatar Customization Complete! ===');
    console.log(`     Session ID: ${session.sessionId}`);
    console.log('     The customized avatar should be visible in the app:');
    console.log('     - Green hair 💚');
    console.log('     - Yellow eyes 💛');
    console.log('     - Golden dress ✨');
    console.log('\n     NOTE: Material modifications persist for the session.');
    console.log('     Refresh or restart the session to reset to default colors.');
  } finally {
    console.log('\n     Note: Session left open for inspection.');
    console.log(`     Session ID: ${session?.sessionId}`);
  }
}

// ============================================================================
// Additional Tests: List Available Avatars
// ============================================================================

async function testListAvatars(): Promise<void> {
  console.log('\n📋 LIST AVAILABLE AVATARS\n');

  await test('List all available avatar models', async () => {
    const result = await harness.executeTool(
      'p1_avatar',
      {
        action: 'list_avatars',
      },
      'root-agent'
    );

    console.log(`     Result: ${result.response.substring(0, 300)}`);
    assertTruthy(result.success, 'List avatars should succeed');

    const rawResult = result.rawResult;
    assertTruthy(rawResult?.avatars, 'Should return avatars array');
    assertTruthy(Array.isArray(rawResult.avatars), 'Avatars should be an array');
    assertTruthy(rawResult.avatars.length > 0, 'Should have at least one avatar');

    console.log(`     Found ${rawResult.avatars.length} available avatars:`);
    for (const avatar of rawResult.avatars) {
      console.log(`       - ${avatar.id}: ${avatar.name} (${avatar.category})`);
    }
  });
}

// ============================================================================
// Test: Demonstrate All Material Properties
// ============================================================================

async function testMaterialProperties(): Promise<void> {
  console.log('\n🔧 MATERIAL PROPERTIES TEST\n');

  let session: ChatSession | null = null;
  const agentId = 'root-agent';

  try {
    await test('Initialize session for material tests', async () => {
      session = await initSession(agentId);
      await setVoiceMode(session, true);
      console.log(`     Session ID: ${session.sessionId}`);
    });

    if (!session) return;

    await sleep(2000);

    // Test metalness property
    await test('Apply metallic effect to hair', async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'modify_material',
          material: {
            meshPattern: 'hair',
            color: '#C0C0C0', // Silver
            metalness: 0.9,
            roughness: 0.1,
          },
        },
        agentId,
        { sessionId: session!.sessionId }
      );

      assertTruthy(result.success, 'Metallic hair modification should succeed');
      console.log(`     ✨ Applied metallic silver to hair`);
    });

    await sleep(1000);

    // Test opacity property
    await test('Apply semi-transparent effect', async () => {
      const result = await harness.executeTool(
        'p1_avatar',
        {
          action: 'modify_material',
          material: {
            meshPattern: 'cloth',
            color: '#FF69B4', // Hot pink
            opacity: 0.7,
          },
        },
        agentId,
        { sessionId: session!.sessionId }
      );

      assertTruthy(result.success, 'Opacity modification should succeed');
      console.log(`     ✨ Applied semi-transparent hot pink to clothing`);
    });

    console.log('\n     Material properties test complete!');
  } finally {
    console.log(`     Session: ${session?.sessionId}`);
  }
}

// ============================================================================
// Main
// ============================================================================

async function main(): Promise<void> {
  // Check server availability
  console.log(`Checking server at ${CONFIG.baseUrl}...`);
  try {
    const response = await fetch(`${CONFIG.baseUrl}/agents/root-agent/sessions/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!response.ok) {
      throw new Error(`Server returned ${response.status}`);
    }
    const data = await response.json();
    console.log(`Server available (test session: ${data.sessionId})\n`);
  } catch (error: any) {
    throw new Error(
      `Server not available at ${CONFIG.baseUrl}. Start desktop app with 'pnpm run dev' first. Error: ${error.message}`
    );
  }

  console.log('🎨 Avatar Custom Appearance E2E Tests\n');
  console.log(`Base URL: ${CONFIG.baseUrl}`);
  console.log('');

  const mode = process.argv[2];

  if (mode === '--list') {
    // Just list available avatars
    await testListAvatars();
  } else if (mode === '--materials') {
    // Test material properties
    await testMaterialProperties();
  } else {
    // Full customization test: Green hair anime girl
    await testListAvatars();
    await testAvatarCustomization();
  }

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

  console.log('\n✅ All tests passed!');
  console.log('\n🎨 Your custom green-haired, yellow-eyed anime girl avatar is ready!');
}

main().catch(console.error);
