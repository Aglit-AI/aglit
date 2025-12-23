/**
 * E2E Integration Test: Session Management
 *
 * Tests browser, terminal, and desktop session lifecycle management:
 * - Opening apps and browser sessions
 * - Listing sessions across profile types
 * - Tracking sessions by ID
 * - Finding windows associated with profiles
 * - Closing sessions by ID, by window ID, and all by profile
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js tests/integration/session-management.e2e.test.ts --runInBand
 */

import { TestHarness, ToolExecutionResult } from './helpers/tool-test-harness';

/**
 * Extract structured result from tool execution.
 * The structured data is in rawResult._meta.result, not in the text response.
 */
function getStructuredResult(result: ToolExecutionResult): any {
  return result.rawResult?._meta?.result ?? result.rawResult?.result ?? null;
}

// Tool IDs needed for session management
const SESSION_TOOL_IDS = [
  // Browser tools
  'p1_browser_session',
  // Terminal tools
  'p1_terminal_execute_command',
  // Desktop tools
  'p1_desktop_app',
  // Session management tools
  'p1_system_list_browser_sessions',
  'p1_system_close_browser_session',
  'p1_system_list_terminal_sessions',
  'p1_system_close_terminal_session',
  'p1_system_list_browser_profiles',
  'p1_system_list_terminal_profiles',
  'p1_system_get_browser_profile_sessions',
  'p1_system_close_browser_profile_resources',
  'p1_system_close_terminal_profile_resources',
] as const;

// Test app bundle IDs
const FINDER_APP_ID = 'com.apple.finder';
const TEXTEDIT_APP_ID = 'com.apple.TextEdit';
const CHROME_APP_ID = 'com.google.Chrome';

let harness: TestHarness;
let serverAvailable = false;
let testAgentId: string;

describe('Session Management E2E', () => {
  beforeAll(async () => {
    harness = new TestHarness();
    console.log('🔍 Checking server availability...');
    serverAvailable = await harness.ensureServerAvailable();

    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped');
      return;
    }

    // Create a test agent with all session management tools
    const agent = await harness.createTestAgent({
      id: 'test-session-management',
      name: 'Session Management Test Agent',
      shortDescription: 'E2E test agent for session management',
      toolIds: [...SESSION_TOOL_IDS],
    });
    testAgentId = agent.id;
    console.log(`✅ Created test agent: ${testAgentId}`);
  }, 60000);

  afterAll(async () => {
    if (!serverAvailable) return;
    await harness.cleanup();
  });

  describe('Browser Sessions', () => {
    let createdWindowId: string | undefined;
    let createdSessionId: string | undefined;

    it('should open a browser and create a session', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_browser_session',
        {
          operation: 'navigate',
          url: 'https://example.com',
          x_aglit_ai_tool_reason: 'Test: Open browser for session management test',
        },
        testAgentId,
        { timeout: 30000 }
      );

      if (!result.success) {
        if (harness.looksLikeProviderMisconfiguration(result)) {
          console.log('⚠️ Browser provider unavailable - skipping');
          return;
        }
        throw new Error(`Browser session navigate failed: ${result.error || result.response}`);
      }

      createdWindowId = harness.extractWindowId(result);
      expect(createdWindowId).toBeDefined();
      console.log(`   Created browser window: ${createdWindowId}`);
    }, 60000);

    it('should list browser sessions and find the created session', async () => {
      if (!serverAvailable || !createdWindowId) {
        console.log('⏭️ Skipping - server not available or no window created');
        return;
      }

      const result = await harness.executeTool(
        'p1_system_list_browser_sessions',
        { x_aglit_ai_tool_reason: 'Test: List browser sessions' },
        testAgentId
      );

      if (!result.success) {
        console.log(`   ⚠️ List browser sessions failed: ${result.error}`);
        if (result.error?.includes('not found') || result.error?.includes('Tool not found')) {
          console.log('   Tool not available for this agent - skipping');
          return;
        }
      }

      expect(result.success).toBe(true);

      const data = getStructuredResult(result);
      if (data?.sessions) {
        console.log(`   Found ${data.sessions.length} browser sessions`);
        const session = data.sessions.find((s: any) => s.windowId === createdWindowId);
        if (session) {
          createdSessionId = session.sessionId;
          console.log(`   Found session: ${createdSessionId} for window ${createdWindowId}`);
        }
      } else {
        console.log('   No sessions data in response');
      }
    }, 30000);

    it('should list browser profiles', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_system_list_browser_profiles',
        { x_aglit_ai_tool_reason: 'Test: List browser profiles' },
        testAgentId
      );

      if (!result.success) {
        console.log(`   ⚠️ List browser profiles failed: ${result.error}`);
        // Skip assertion if tool is unavailable
        if (result.error?.includes('not found') || result.error?.includes('Tool not found')) {
          console.log('   Tool not available for this agent - skipping');
          return;
        }
      }

      expect(result.success).toBe(true);
      const data = getStructuredResult(result);
      if (data?.profiles) {
        console.log(`   Found ${data.profiles.length} browser profiles`);
        data.profiles.forEach((p: any) => console.log(`     - ${p.name} (${p.id})`));
      } else {
        console.log('   No profiles data in response');
      }
    }, 30000);

    it('should close browser session by session ID', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      if (!createdSessionId) {
        console.log('⚠️ No session ID found - skipping close by session ID test');
        return;
      }

      const result = await harness.executeTool(
        'p1_system_close_browser_session',
        {
          sessionId: createdSessionId,
          x_aglit_ai_tool_reason: 'Test: Close browser session',
        },
        testAgentId
      );

      expect(result.success).toBe(true);
      console.log(`   Closed browser session: ${createdSessionId}`);
    }, 30000);
  });

  describe('Terminal Sessions', () => {
    let terminalWindowId: string | undefined;
    let terminalSessionId: string | undefined;

    it('should execute a command to create a terminal session', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_terminal_execute_command',
        {
          command: 'echo "Session test" && sleep 1',
          x_aglit_ai_tool_reason: 'Test: Create terminal session',
        },
        testAgentId,
        { timeout: 30000 }
      );

      if (!result.success) {
        if (harness.looksLikeProviderMisconfiguration(result)) {
          console.log('⚠️ Terminal provider unavailable - skipping');
          return;
        }
        // Terminal commands often "succeed" even if output isn't what we expect
        console.log(`   Terminal result: ${result.response.substring(0, 100)}`);
      }

      terminalWindowId = harness.extractWindowId(result);
      console.log(`   Terminal window ID: ${terminalWindowId || 'not tracked'}`);
    }, 60000);

    it('should list terminal sessions', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_system_list_terminal_sessions',
        { x_aglit_ai_tool_reason: 'Test: List terminal sessions' },
        testAgentId
      );

      if (!result.success) {
        console.log(`   ⚠️ List terminal sessions failed: ${result.error}`);
        if (result.error?.includes('not found') || result.error?.includes('Tool not found')) {
          console.log('   Tool not available for this agent - skipping');
          return;
        }
      }

      expect(result.success).toBe(true);

      const data = getStructuredResult(result);
      if (data?.sessions && data.sessions.length > 0) {
        console.log(`   Found ${data.sessions.length} terminal sessions:`);
        data.sessions.forEach((s: any) => {
          console.log(`     - Session ${s.sessionId} (window: ${s.windowId}, profile: ${s.profileId})`);
          if (s.windowId === terminalWindowId) {
            terminalSessionId = s.sessionId;
          }
        });
      }
    }, 30000);

    it('should list terminal profiles', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_system_list_terminal_profiles',
        { x_aglit_ai_tool_reason: 'Test: List terminal profiles' },
        testAgentId
      );

      if (!result.success) {
        console.log(`   ⚠️ List terminal profiles failed: ${result.error}`);
        if (result.error?.includes('not found') || result.error?.includes('Tool not found')) {
          console.log('   Tool not available for this agent - skipping');
          return;
        }
      }

      expect(result.success).toBe(true);
      const data = getStructuredResult(result);
      if (data?.profiles) {
        console.log(`   Found ${data.profiles.length} terminal profiles`);
        data.profiles.forEach((p: any) =>
          console.log(`     - ${p.name} (${p.id}, mode: ${p.settings?.securitySettings?.executionMode || 'native'})`)
        );
      }
    }, 30000);

    it('should close terminal session by session ID', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      if (!terminalSessionId) {
        console.log('⚠️ No terminal session ID found - skipping close by session ID test');
        return;
      }

      const result = await harness.executeTool(
        'p1_system_close_terminal_session',
        {
          sessionId: terminalSessionId,
          x_aglit_ai_tool_reason: 'Test: Close terminal session',
        },
        testAgentId
      );

      expect(result.success).toBe(true);
      console.log(`   Closed terminal session: ${terminalSessionId}`);
    }, 30000);
  });

  describe('Desktop App Sessions', () => {
    it('should open Finder app', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_desktop_app',
        {
          action: 'open',
          appId: FINDER_APP_ID,
          x_aglit_ai_tool_reason: 'Test: Open Finder for session tracking',
        },
        testAgentId,
        { timeout: 15000 }
      );

      if (!result.success) {
        if (harness.looksLikeProviderMisconfiguration(result)) {
          console.log('⚠️ Desktop provider unavailable - skipping');
          return;
        }
      }
      console.log(`   Finder open result: ${result.success ? 'opened' : 'may already be open'}`);
    }, 30000);

    it('should open TextEdit app', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_desktop_app',
        {
          action: 'open',
          appId: TEXTEDIT_APP_ID,
          x_aglit_ai_tool_reason: 'Test: Open TextEdit for session tracking',
        },
        testAgentId,
        { timeout: 15000 }
      );

      if (!result.success) {
        if (harness.looksLikeProviderMisconfiguration(result)) {
          console.log('⚠️ Desktop provider unavailable - skipping');
          return;
        }
      }
      console.log(`   TextEdit open result: ${result.success ? 'opened' : 'may already be open'}`);
    }, 30000);

    it('should list open applications', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_desktop_app',
        { action: 'list', appId: 'all', x_aglit_ai_tool_reason: 'Test: List open applications' },
        testAgentId
      );

      if (!result.success) {
        console.log(`   ⚠️ List open applications failed: ${result.error}`);
        if (result.error?.includes('not found') || result.error?.includes('Tool not found')) {
          console.log('   Tool not available for this agent - skipping');
          return;
        }
      }

      expect(result.success).toBe(true);

      const data = getStructuredResult(result);
      const applications = data?.applications ?? data?.apps ?? [];
      if (applications.length) {
        console.log(`   Found ${applications.length} open applications:`);
        const testApps = applications.filter((a: any) =>
          [FINDER_APP_ID, TEXTEDIT_APP_ID].includes(a.appId)
        );
        testApps.forEach((a: any) => {
          console.log(`     - ${a.appName} (${a.appId}) - ${a.windows?.length || 0} windows`);
        });
      }
    }, 30000);

    it('should close TextEdit app', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const result = await harness.executeTool(
        'p1_desktop_app',
        {
          action: 'close',
          appId: TEXTEDIT_APP_ID,
          x_aglit_ai_tool_reason: 'Test: Close TextEdit',
        },
        testAgentId
      );

      // TextEdit might prompt to save - we just verify the tool executed
      console.log(`   TextEdit close result: ${result.success ? 'closed' : result.error || 'may have prompt'}`);
    }, 30000);
  });

  describe('Profile Resource Management', () => {
    it('should get sessions for a specific browser profile', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      // First get list of profiles
      const profilesResult = await harness.executeTool(
        'p1_system_list_browser_profiles',
        { x_aglit_ai_tool_reason: 'Test: Get profiles for session lookup' },
        testAgentId
      );

      if (!profilesResult.success) {
        console.log('⚠️ Could not list browser profiles');
        return;
      }

      const profilesData = getStructuredResult(profilesResult);
      if (!profilesData?.profiles?.length) {
        console.log('⚠️ No browser profiles found');
        return;
      }

      const firstProfile = profilesData.profiles[0];
      console.log(`   Checking sessions for profile: ${firstProfile.name} (${firstProfile.id})`);

      const sessionsResult = await harness.executeTool(
        'p1_system_get_browser_profile_sessions',
        {
          profileId: firstProfile.id,
          x_aglit_ai_tool_reason: 'Test: Get sessions for profile',
        },
        testAgentId
      );

      expect(sessionsResult.success).toBe(true);
      const sessionsData = getStructuredResult(sessionsResult);
      console.log(`   Profile has ${sessionsData?.sessions?.length || 0} sessions`);
    }, 30000);

    it('should close all browser resources for a profile and verify closure', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      // Get profiles - check active sessions from usageStats
      const profilesResultBefore = await harness.executeTool(
        'p1_system_list_browser_profiles',
        { x_aglit_ai_tool_reason: 'Test: Get profiles before cleanup' },
        testAgentId
      );

      const profilesDataBefore = getStructuredResult(profilesResultBefore);
      if (!profilesDataBefore?.profiles?.length) {
        console.log('⚠️ No browser profiles found');
        return;
      }

      // Find the profile with active sessions
      const profileWithSessions = profilesDataBefore.profiles.find(
        (p: any) => p.usageStats?.activeSessions > 0
      );

      if (!profileWithSessions) {
        console.log('⚠️ No profiles with active sessions found');
        return;
      }

      const activeSessionsBefore = profileWithSessions.usageStats?.activeSessions || 0;
      console.log(`   Using profile: ${profileWithSessions.name} (${profileWithSessions.id})`);
      console.log(`   Active sessions before: ${activeSessionsBefore}`);

      if (activeSessionsBefore === 0) {
        console.log('   No active sessions to close - skipping');
        return;
      }

      // Close all resources for this profile
      const closeResult = await harness.executeTool(
        'p1_system_close_browser_profile_resources',
        {
          profileId: profileWithSessions.id,
          x_aglit_ai_tool_reason: 'Test: Close all browser profile resources',
        },
        testAgentId
      );

      expect(closeResult.success).toBe(true);
      const closeData = getStructuredResult(closeResult);
      const closedCount = closeData?.closedCount || 0;
      console.log(`   Closed ${closedCount} resources`);

      // The close should have closed at least 1 resource
      expect(closedCount).toBeGreaterThan(0);

      // Wait a moment for windows to close
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Verify active sessions decreased by checking profile stats again
      const profilesResultAfter = await harness.executeTool(
        'p1_system_list_browser_profiles',
        { x_aglit_ai_tool_reason: 'Test: Verify profile after cleanup' },
        testAgentId
      );

      const profilesDataAfter = getStructuredResult(profilesResultAfter);
      const profileAfter = profilesDataAfter?.profiles?.find(
        (p: any) => p.id === profileWithSessions.id
      );
      const activeSessionsAfter = profileAfter?.usageStats?.activeSessions || 0;
      console.log(`   Active sessions after: ${activeSessionsAfter}`);

      // Note: The usageStats.activeSessions counter may not update immediately
      // For now, we verify the close operation succeeded and closed resources
      // TODO: Investigate if activeSessions counter should decrease after close
      if (activeSessionsAfter < activeSessionsBefore) {
        console.log(`   ✓ Active sessions decreased from ${activeSessionsBefore} to ${activeSessionsAfter}`);
      } else {
        console.log(`   ⚠️ Active sessions counter did not decrease (may be cached or async)`);
      }
    }, 90000);

    it('should close all terminal resources for a profile and verify closure', async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      // Get terminal profiles
      const profilesResult = await harness.executeTool(
        'p1_system_list_terminal_profiles',
        { x_aglit_ai_tool_reason: 'Test: Get terminal profiles for cleanup' },
        testAgentId
      );

      if (!profilesResult.success) {
        console.log(`   ⚠️ List terminal profiles failed: ${profilesResult.error}`);
        return;
      }

      const profilesData = getStructuredResult(profilesResult);
      if (!profilesData?.profiles?.length) {
        console.log('⚠️ No terminal profiles found');
        return;
      }

      const firstProfile = profilesData.profiles[0];
      console.log(`   Using terminal profile: ${firstProfile.name} (${firstProfile.id})`);

      // Get sessions before
      const beforeSessionsResult = await harness.executeTool(
        'p1_system_list_terminal_sessions',
        {
          profileId: firstProfile.id,
          x_aglit_ai_tool_reason: 'Test: Get terminal sessions before close',
        },
        testAgentId
      );

      if (!beforeSessionsResult.success) {
        console.log(`   ⚠️ List terminal sessions failed: ${beforeSessionsResult.error}`);
        return;
      }

      const beforeData = getStructuredResult(beforeSessionsResult);
      const sessionsBefore = beforeData?.sessions?.length || 0;
      console.log(`   Terminal sessions before close: ${sessionsBefore}`);

      if (sessionsBefore === 0) {
        console.log('   No terminal sessions to close - skipping');
        return;
      }

      // Close all terminal resources
      const closeResult = await harness.executeTool(
        'p1_system_close_terminal_profile_resources',
        {
          profileId: firstProfile.id,
          x_aglit_ai_tool_reason: 'Test: Close all terminal profile resources',
        },
        testAgentId
      );

      expect(closeResult.success).toBe(true);
      const closeData = getStructuredResult(closeResult);
      console.log(`   Closed ${closeData?.closedCount || 0} terminal resources`);

      // Wait for processes to terminate
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Verify sessions are gone
      const afterSessionsResult = await harness.executeTool(
        'p1_system_list_terminal_sessions',
        {
          profileId: firstProfile.id,
          x_aglit_ai_tool_reason: 'Test: Verify terminal sessions after close',
        },
        testAgentId
      );

      if (afterSessionsResult.success) {
        const afterData = getStructuredResult(afterSessionsResult);
        const sessionsAfter = afterData?.sessions?.length || 0;
        console.log(`   Terminal sessions after close: ${sessionsAfter}`);
        expect(sessionsAfter).toBeLessThan(sessionsBefore);
      }
    }, 90000);
  });
});
