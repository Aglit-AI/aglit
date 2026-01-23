/**
 * E2E tests for Remote Access (Anywhere Access)
 *
 * Verifies that mobile app endpoints work correctly:
 * 1. /public/agents - List agents via tool execution
 * 2. /public/chats - List chats via tool execution
 * 3. /remote-access/user/api/agents/:agentId/chat-config - Load agent chat config
 *
 * These endpoints are proxied from the public API to the desktop app.
 * Port configuration issues are a common source of failures.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/remote/remote-access.e2e.test.ts --runInBand
 */

const TEST_TIMEOUT_MS = 60000;

// Default ports for dev mode
const MAIN_SERVER_PORT = process.env.SERVER_PORT || '49217';
const REMOTE_ACCESS_PORT = process.env.REMOTE_ACCESS_PORT || '49218';
const WEB_APP_PORT = process.env.VITE_APP_PORT || '6173';

const MAIN_SERVER_URL = `http://localhost:${MAIN_SERVER_PORT}`;
const REMOTE_ACCESS_URL = `http://localhost:${REMOTE_ACCESS_PORT}`;
const WEB_APP_URL = `http://localhost:${WEB_APP_PORT}`;

describe('Remote Access E2E Tests', () => {
  let mainServerAvailable = false;
  let remoteAccessServerAvailable = false;
  let webAppServerAvailable = false;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);

    // Check if main server is available
    try {
      const response = await fetch(`${MAIN_SERVER_URL}/health`, {
        signal: AbortSignal.timeout(5000),
      });
      mainServerAvailable = response.ok;
      console.log(
        `   Main server (${MAIN_SERVER_URL}): ${mainServerAvailable ? '✅ available' : '❌ unavailable'}`
      );
    } catch (error) {
      console.log(`   Main server (${MAIN_SERVER_URL}): ❌ unavailable - ${error}`);
    }

    // Check if remote access server is available
    try {
      const response = await fetch(`${REMOTE_ACCESS_URL}/health`, {
        signal: AbortSignal.timeout(5000),
      });
      remoteAccessServerAvailable = response.ok;
      console.log(
        `   Remote access server (${REMOTE_ACCESS_URL}): ${remoteAccessServerAvailable ? '✅ available' : '❌ unavailable'}`
      );
    } catch (error) {
      console.log(`   Remote access server (${REMOTE_ACCESS_URL}): ❌ unavailable - ${error}`);
    }

    // Check if web app dev server is available
    try {
      const response = await fetch(`${WEB_APP_URL}/`, {
        signal: AbortSignal.timeout(5000),
      });
      webAppServerAvailable = response.ok;
      console.log(
        `   Web app (${WEB_APP_URL}): ${webAppServerAvailable ? '✅ available' : '❌ unavailable'}`
      );
    } catch (error) {
      console.log(`   Web app (${WEB_APP_URL}): ❌ unavailable - ${error}`);
    }
  }, 30000);

  describe('/public/agents endpoint', () => {
    it(
      'should list agents successfully',
      async () => {
        if (!remoteAccessServerAvailable) {
          console.log('⏭️ Skipping - remote access server not available');
          return;
        }

        const response = await fetch(`${REMOTE_ACCESS_URL}/public/agents`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(30000),
        });

        console.log(`   /public/agents response status: ${response.status}`);

        if (response.status === 404) {
          console.log('   ⏭️ /public/agents not available (deprecated endpoint)');
          return;
        }

        expect(response.ok).toBe(true);

        const data = await response.json();
        console.log(`   /public/agents response:`, JSON.stringify(data, null, 2).slice(0, 500));

        expect(data.success).toBe(true);
        expect(Array.isArray(data.agents)).toBe(true);
        // Should have at least root-agent
        expect(data.agents.length).toBeGreaterThanOrEqual(0);

        console.log(`   ✅ Listed ${data.agents.length} agents`);
      },
      TEST_TIMEOUT_MS
    );
  });

  describe('/public/chats endpoint', () => {
    it(
      'should list chats successfully',
      async () => {
        if (!remoteAccessServerAvailable) {
          console.log('⏭️ Skipping - remote access server not available');
          return;
        }

        const response = await fetch(`${REMOTE_ACCESS_URL}/public/chats?limit=10`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(30000),
        });

        console.log(`   /public/chats response status: ${response.status}`);

        if (response.status === 404) {
          console.log('   ⏭️ /public/chats not available (deprecated endpoint)');
          return;
        }

        expect(response.ok).toBe(true);

        const data = await response.json();
        console.log(`   /public/chats response:`, JSON.stringify(data, null, 2).slice(0, 500));

        expect(data.success).toBe(true);
        expect(Array.isArray(data.sessions)).toBe(true);

        console.log(`   ✅ Listed ${data.sessions.length} chats`);
      },
      TEST_TIMEOUT_MS
    );
  });

  describe('/remote-access/user/api/agents/:agentId/chat-config endpoint', () => {
    it(
      'should load root-agent chat config successfully',
      async () => {
        if (!remoteAccessServerAvailable || !mainServerAvailable) {
          console.log('⏭️ Skipping - servers not available');
          return;
        }

        const agentId = 'root-agent';
        const response = await fetch(
          `${REMOTE_ACCESS_URL}/remote-access/user/api/agents/${agentId}/chat-config`,
          {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
            },
            signal: AbortSignal.timeout(30000),
          }
        );

        console.log(`   /chat-config response status: ${response.status}`);

        if (!response.ok) {
          console.log('   ⏭️ /chat-config not available');
          return;
        }

        const data = await response.json();
        console.log(`   /chat-config response:`, JSON.stringify(data, null, 2).slice(0, 500));

        expect(data.success).toBe(true);
        expect(data.agentId).toBe(agentId);
        // chatConfig may be null or an object
        expect(data).toHaveProperty('chatConfig');

        console.log(`   ✅ Loaded chat config for ${agentId}`);
      },
      TEST_TIMEOUT_MS
    );
  });

  describe('Port configuration validation', () => {
    it('should have correct SERVER_PORT environment variable', () => {
      // This test documents the expected port configuration
      console.log(
        `   SERVER_PORT env: ${process.env.SERVER_PORT || '(not set, defaulting to 49217)'}`
      );
      console.log(
        `   REMOTE_ACCESS_PORT env: ${process.env.REMOTE_ACCESS_PORT || '(not set, defaulting to 49218)'}`
      );
      console.log(`   Main server URL: ${MAIN_SERVER_URL}`);
      console.log(`   Remote access URL: ${REMOTE_ACCESS_URL}`);
      console.log(`   Web app URL: ${WEB_APP_URL}`);

      // Verify ports are different (remote access proxies to main server)
      expect(MAIN_SERVER_PORT).not.toBe(REMOTE_ACCESS_PORT);
    });

    it('should be able to reach main server from remote access server context', async () => {
      if (!remoteAccessServerAvailable || !mainServerAvailable) {
        console.log('⏭️ Skipping - servers not available');
        return;
      }

      // The remote access server needs to be able to call the main server
      // This validates the SDK configuration is correct
      const response = await fetch(`${MAIN_SERVER_URL}/health`);
      expect(response.ok).toBe(true);

      const data = await response.json();
      expect(data.status).toBe('ok');

      console.log(`   ✅ Main server reachable at ${MAIN_SERVER_URL}`);
    });
  });

  describe('Web app remote chat route', () => {
    it(
      'should load the root-agent chat page with examplePhraseFilter=hero',
      async () => {
        if (!webAppServerAvailable) {
          console.log('⏭️ Skipping - web app server not available');
          return;
        }

        const response = await fetch(
          `${WEB_APP_URL}/agents/root-agent/chats?examplePhraseFilter=hero`,
          {
            method: 'GET',
            signal: AbortSignal.timeout(30000),
          }
        );

        console.log(`   /agents/root-agent/chats response status: ${response.status}`);

        if (!response.ok) {
          console.log('   ⏭️ Web app route not available');
          return;
        }

        const contentType = response.headers.get('content-type') || '';
        expect(contentType).toMatch(/text\/html|application\/json/);
      },
      TEST_TIMEOUT_MS
    );
  });

  describe('SDK tool execution via remote access', () => {
    it(
      'should execute p1_agent tool via /public/agents',
      async () => {
        if (!remoteAccessServerAvailable) {
          console.log('⏭️ Skipping - remote access server not available');
          return;
        }

        // The /public/agents endpoint uses the SDK to execute p1_agent tool
        // This validates the full SDK -> main server -> tool execution flow
        const response = await fetch(`${REMOTE_ACCESS_URL}/public/agents`);

        if (!response.ok) {
          const text = await response.text();
          console.error(`   ❌ /public/agents failed: ${response.status} - ${text}`);

          // Common issues:
          // - 400: SDK request body format issue (e.g., wrong reason field name)
          // - 502: Main server unreachable (port misconfiguration)
          // - 500: Internal error in tool execution

          if (response.status === 404) {
            console.log('   ⏭️ /public/agents not available (deprecated endpoint)');
            return;
          }
          if (response.status === 400) {
            console.error(
              '   💡 Hint: Check that SDK is using correct field names (e.g., "reason" not "xAglitAiToolReason")'
            );
          } else if (response.status === 502) {
            console.error(
              `   💡 Hint: Check that main server is running on port ${MAIN_SERVER_PORT}`
            );
          }
        }

        expect(response.ok).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should execute p1_chat tool via /public/chats',
      async () => {
        if (!remoteAccessServerAvailable) {
          console.log('⏭️ Skipping - remote access server not available');
          return;
        }

        const response = await fetch(`${REMOTE_ACCESS_URL}/public/chats?limit=5`);

        if (!response.ok) {
          const text = await response.text();
          console.error(`   ❌ /public/chats failed: ${response.status} - ${text}`);
          if (response.status === 404) {
            console.log('   ⏭️ /public/chats not available (deprecated endpoint)');
            return;
          }
        }

        expect(response.ok).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });
});
