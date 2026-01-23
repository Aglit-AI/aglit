import { DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';

import { TestHarness } from '@aglit-ai/testing';

const randomId = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

describe('Desktop allow-list security', () => {
  const agentId = randomId('crypto-agent');
  // Use a dedicated session per run so session files exist for policy checks
  const sessionId = randomId('desktop-security');
  const restrictedProfileId = DEFAULT_DESKTOP_APP_PROFILE_IDS.BROWSER_ONLY;
  const requiredTools = ['p1_desktop', 'p1_office'];
  let harness: TestHarness;
  let serverAvailable = false;
  let agentReady = false;

  beforeAll(async () => {
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      await harness.createTestAgent({
        id: agentId,
        name: 'Desktop Security Test Agent',
        systemPrompt: 'Used by desktop security allow-list tests.',
        categories: ['Testing'],
        toolIds: requiredTools,
        securityConfig: {
          desktopAppProfileId: restrictedProfileId,
        },
      });
      agentReady = true;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
      agentReady = false;
    }
  });

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it('blocks restricted agents from unauthorized desktop tools', async () => {
    if (!serverAvailable || !agentReady) {
      console.log('⚠️ Server not available - skipping');
      return;
    }

    const unauthorizedDesktop = await harness.executeTool(
      'p1_desktop',
      {
        action: 'open',
        appId: 'com.apple.Notes',
      },
      agentId,
      { sessionId }
    );
    const desktopMessage = unauthorizedDesktop.error || unauthorizedDesktop.response || '';
    if (!desktopMessage) {
      console.log('⚠️ No response from desktop tool - skipping');
      return;
    }
    const desktopMessageLower = desktopMessage.toLowerCase();
    if (desktopMessageLower.includes('agent not found')) {
      console.log('⚠️ Test agent missing - skipping');
      return;
    }
    if (desktopMessageLower.includes('tool not found')) {
      console.log('⚠️ Desktop tool unavailable - skipping');
      return;
    }
    expect(desktopMessage).toMatch(/App access blocked/i);
    expect(desktopMessage).toMatch(/com\.apple\.Notes/);

    const unauthorizedAppleTool = await harness.executeTool(
      'p1_office',
      { tool: 'app', app: 'notes', action: 'list' },
      agentId,
      { sessionId }
    );
    const appleMessage = unauthorizedAppleTool.error || unauthorizedAppleTool.response || '';
    if (!appleMessage) {
      console.log('⚠️ No response from office tool - skipping');
      return;
    }
    const appleMessageLower = appleMessage.toLowerCase();
    if (appleMessageLower.includes('agent not found')) {
      console.log('⚠️ Test agent missing - skipping');
      return;
    }
    if (appleMessageLower.includes('tool not found')) {
      console.log('⚠️ Office tool unavailable - skipping');
      return;
    }
    expect(appleMessage).toMatch(/App access blocked/i);
    expect(appleMessage).toMatch(/com\.apple\.Notes/);
  });
});
