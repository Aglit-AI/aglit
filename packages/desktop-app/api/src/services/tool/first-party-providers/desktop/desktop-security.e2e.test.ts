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

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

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
  });

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it('blocks restricted agents from unauthorized desktop tools', async () => {
    if (!serverAvailable) {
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
    expect(unauthorizedDesktop.rawResult?.isError).toBe(true);
    const desktopMessage = unauthorizedDesktop.response || '';
    expect(desktopMessage).toMatch(/App access blocked/i);
    expect(desktopMessage).toMatch(/com\.apple\.Notes/);

    const unauthorizedAppleTool = await harness.executeTool(
      'p1_office',
      { tool: 'app', app: 'notes', action: 'list' },
      agentId,
      { sessionId }
    );
    expect(unauthorizedAppleTool.rawResult?.isError).toBe(true);
    const appleMessage = unauthorizedAppleTool.response || '';
    expect(appleMessage).toMatch(/App access blocked/i);
    expect(appleMessage).toMatch(/com\.apple\.Notes/);
  });
});
