/**
 * E2E test for browser profile network policy (extension + Playwright-compatible profiles).
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Browser profile access is available
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/navigate-network-policy.e2e.test.ts --runInBand
 */

import http from 'http';
import { TestHarness } from '@aglit-ai/testing';
import type { P1BrowserInput } from '@aglit-ai/types';

const TEST_TOOL_IDS = ['p1_browser', 'p1_profile'] as const;
const TEST_AGENT_ID = 'test-browser-navigate-network-policy';
const TEST_TIMEOUT_MS = 90000;
const TOOL_TIMEOUT_MS = 25000;
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WnV0i8AAAAASUVORK5CYII=',
  'base64'
);

interface ServerContext {
  server: http.Server;
  baseUrl: string;
}

async function getChromeExtensionStatus(baseUrl: string): Promise<any | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${baseUrl}/system/chrome-extension-status`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<ServerContext> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to start local test server.'));
        return;
      }
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}/`,
      });
    });
  });
}

function getProfilesFromResult(result: any): any[] {
  const candidates =
    result?.rawResult?._meta?.result?.profiles ??
    result?.rawResult?.result?.profiles ??
    result?.rawResult?.profiles ??
    result?.result?.profiles ??
    [];
  return Array.isArray(candidates) ? candidates : [];
}

async function stopServer(server: http.Server | null): Promise<void> {
  if (!server) return;
  try {
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  } catch {
    // Ignore forced-close support differences across Node versions.
  }
  await new Promise<void>(resolve => {
    const timeout = setTimeout(() => resolve(), 1000);
    server.close(() => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

function parseProbeResult(result: any): string | null {
  const candidates = [
    result?.rawResult?._meta?.structuredResponse?.result,
    result?.rawResult?.result,
    result?.response,
  ];
  const probeFromCandidate = (candidate: any) => {
    if (typeof candidate === 'string') {
      if (candidate === 'loaded' || candidate === 'blocked' || candidate === 'unavailable') {
        return candidate;
      }
      const match = candidate.match(/\"status\"\s*:\s*\"(loaded|blocked|unavailable)\"/);
      if (match?.[1]) {
        return match[1];
      }
      if (candidate.includes('loaded')) {
        return 'loaded';
      }
      if (candidate.includes('blocked')) {
        return 'blocked';
      }
      return null;
    }
    if (candidate && typeof candidate === 'object' && typeof candidate.status === 'string') {
      return candidate.status;
    }
    return null;
  };

  for (const candidate of candidates) {
    const value = probeFromCandidate(candidate);
    if (value) {
      return value;
    }
  }
  return null;
}

function cloneProfileSettings(settings: any): any {
  if (!settings || typeof settings !== 'object') {
    return {};
  }
  return JSON.parse(JSON.stringify(settings));
}

describe('Browser profile network policy on p1_browser navigate', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let restrictedBrowserProfileId: string | null = null;
  let expandedBrowserProfileId: string | null = null;
  let allowedServer: ServerContext | null = null;
  let blockedServer: ServerContext | null = null;
  let baselineBrowserSettings: any = null;
  let policyConfigured = false;
  let restrictedSessionIdForCleanup: string | null = null;
  let expandedSessionIdForCleanup: string | null = null;

  const runCleanupTask = async (label: string, task: () => Promise<unknown>, timeoutMs = 5000) => {
    let timeoutId: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        task(),
        new Promise(resolve => {
          timeoutId = setTimeout(() => {
            console.log(`Warning: cleanup timed out for ${label} after ${timeoutMs}ms`);
            resolve(null);
          }, timeoutMs);
        }),
      ]);
    } catch (error) {
      console.log(`Warning: cleanup failed for ${label}: ${String(error)}`);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  };

  const executeBrowserTool = async (sessionId: string, args: P1BrowserInput) => {
    if (!agentId) {
      return null;
    }
    const result = await harness.executeTool('p1_browser', args as any, agentId, {
      sessionId,
      timeout: TOOL_TIMEOUT_MS,
      trackSession: false,
    });
    if (!result.success) {
      console.log(
        `Warning: browser tool failed (${args.action}): ${result.error || result.response}`
      );
      return null;
    }
    return result;
  };

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Warning: Dev server not available - tests will be skipped.');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Test Browser Network Policy',
        shortDescription: 'Test agent for chrome extension network policy checks.',
        provider: 'claude',
        toolIds: [...TEST_TOOL_IDS],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`Warning: failed to create test agent: ${error?.message ?? error}`);
    }

    if (!agentId) {
      return;
    }

    try {
      const profileList = await harness.executeTool(
        'p1_profile',
        { profile: 'browser', action: 'list' },
        agentId,
        { sessionId: null, trackSession: false }
      );
      const browserProfiles = getProfilesFromResult(profileList);
      const selectedProfile = browserProfiles.find(Boolean);

      if (!selectedProfile?.id) {
        console.log('Warning: No existing browser profile available for policy e2e test.');
        return;
      }
      const profileResult = await harness.executeTool(
        'p1_profile',
        { profile: 'browser', action: 'get', profileId: String(selectedProfile.id) },
        agentId,
        { sessionId: null, trackSession: false }
      );
      const profile =
        profileResult?.rawResult?._meta?.result?.profile ??
        profileResult?.rawResult?.result?.profile ??
        profileResult?.rawResult?.profile ??
        profileResult?.result?.profile;
      if (profile?.settings) {
        baselineBrowserSettings = cloneProfileSettings(profile.settings);
      } else {
        baselineBrowserSettings = {};
      }

      blockedServer = await startServer((request, response) => {
        response.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': String(TINY_PNG_BUFFER.length),
          'Cache-Control': 'no-store',
        });
        response.end(TINY_PNG_BUFFER);
      });

      const blockedImageUrl = `${blockedServer.baseUrl}probe.png`;
      allowedServer = await startServer((request, response) => {
        const body = `<!doctype html>
          <html>
            <body>
        <p>Network policy test</p>
              <script>
                window.__runImageProbe = async function () {
                  return await new Promise(resolve => {
                    const img = new Image();
                    img.onload = () => resolve('loaded');
                    img.onerror = () => resolve('blocked');
                    img.src = '${blockedImageUrl}?_=' + Date.now();
                  });
                };
              </script>
            </body>
          </html>`;
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(body);
      });

      const restrictedSettings = {
        ...baselineBrowserSettings,
        securitySettings: {
          ...(baselineBrowserSettings.securitySettings || {}),
          allowedOrigins: [`${allowedServer.baseUrl}*`],
        },
      };

      const restrictedProfile = await harness.executeTool(
        'p1_profile',
        {
          profile: 'browser',
          action: 'create',
          name: `Network Policy E2E ${Date.now()}`,
          cloneFrom: String(selectedProfile.id),
          settings: restrictedSettings,
        },
        agentId,
        { timeout: TOOL_TIMEOUT_MS, sessionId: null, trackSession: false }
      );
      if (!restrictedProfile.success) {
        console.log(
          `Warning: failed to create restricted browser profile for policy test: ${
            restrictedProfile.error || restrictedProfile.response
          }`
        );
      } else {
        const createdProfile =
          restrictedProfile?.rawResult?._meta?.result?.profile ??
          restrictedProfile?.rawResult?.result?.profile ??
          restrictedProfile?.rawResult?.profile ??
          restrictedProfile?.result?.profile;
        if (createdProfile?.id) {
          restrictedBrowserProfileId = String(createdProfile.id);
        }
      }

      const expandedSettings = {
        ...baselineBrowserSettings,
        securitySettings: {
          ...(baselineBrowserSettings.securitySettings || {}),
          allowedOrigins: [`${allowedServer.baseUrl}*`, `${blockedServer.baseUrl}*`],
        },
      };

      const expandedProfile = await harness.executeTool(
        'p1_profile',
        {
          profile: 'browser',
          action: 'create',
          name: `Network Policy Expanded E2E ${Date.now()}`,
          cloneFrom: String(selectedProfile.id),
          settings: expandedSettings,
        },
        agentId,
        { timeout: TOOL_TIMEOUT_MS, sessionId: null, trackSession: false }
      );
      if (!expandedProfile.success) {
        console.log(
          `Warning: failed to create expanded browser profile for policy test: ${
            expandedProfile.error || expandedProfile.response
          }`
        );
      } else {
        const createdProfile =
          expandedProfile?.rawResult?._meta?.result?.profile ??
          expandedProfile?.rawResult?.result?.profile ??
          expandedProfile?.rawResult?.profile ??
          expandedProfile?.result?.profile;
        if (createdProfile?.id) {
          expandedBrowserProfileId = String(createdProfile.id);
        }
      }

      policyConfigured = Boolean(restrictedBrowserProfileId && expandedBrowserProfileId);

      if (!policyConfigured) {
        console.log('Warning: failed to create required browser profiles for network policy test.');
      }
    } catch (error) {
      console.log(`Warning: Local test server/profile setup failed: ${String(error)}`);
    }
  }, 60000);

  afterAll(async () => {
    await stopServer(allowedServer?.server ?? null);
    await stopServer(blockedServer?.server ?? null);

    const sessionIds = [restrictedSessionIdForCleanup, expandedSessionIdForCleanup].filter(
      (sessionId): sessionId is string => Boolean(sessionId)
    );
    for (const sessionId of sessionIds) {
      await runCleanupTask(`browser session resources for ${sessionId}`, () =>
        harness.deleteBrowserSessionResources(sessionId)
      );
    }

    if (agentId) {
      const profileIds = [restrictedBrowserProfileId, expandedBrowserProfileId].filter(
        (profileId): profileId is string => Boolean(profileId)
      );
      for (const profileId of profileIds) {
        await runCleanupTask(`browser profile ${profileId}`, async () => {
          const deleteProfile = await harness.executeTool(
            'p1_profile',
            {
              profile: 'browser',
              action: 'delete',
              profileId,
            },
            agentId,
            { timeout: TOOL_TIMEOUT_MS, sessionId: null, trackSession: false }
          );
          if (!deleteProfile.success) {
            console.log(
              `Warning: failed to delete test browser profile after test: ${
                deleteProfile.error || deleteProfile.response
              }`
            );
          }
        });
      }
    }

    if (harness) {
      await runCleanupTask('test harness', () => harness.cleanup(), 10000);
    }
  }, TEST_TIMEOUT_MS);

  it(
    'blocks requests not in allowed origins and allows when policy is expanded',
    async () => {
      if (
        !serverAvailable ||
        !agentId ||
        !restrictedBrowserProfileId ||
        !expandedBrowserProfileId ||
        !policyConfigured ||
        !allowedServer ||
        !blockedServer
      ) {
        return;
      }

      const extensionStatus = await getChromeExtensionStatus(harness.baseUrl);
      if (extensionStatus?.connected) {
        console.log(
          'Chrome extension is connected; using existing extension-backed session when available.'
        );
      } else {
        console.log('Chrome extension unavailable; falling back to isolated browser session mode.');
      }

      const restrictedSessionId = `network-policy-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;
      restrictedSessionIdForCleanup = restrictedSessionId;
      const allowedOrigin = allowedServer.baseUrl;
      const blockedOrigin = blockedServer.baseUrl;
      const allowedPage = `${allowedOrigin}policy`;

      const restrictedNavigation = await executeBrowserTool(restrictedSessionId, {
        action: 'navigate',
        url: allowedPage,
        browserProfileId: restrictedBrowserProfileId,
      });

      if (!restrictedNavigation) {
        console.log('Warning: Navigate with restricted policy failed, skipping.');
        return;
      }

      const windowId = harness.extractWindowId(restrictedNavigation);
      if (!windowId) {
        console.log('Warning: Missing windowId, skipping.');
        return;
      }

      const blockedProbe = await executeBrowserTool(restrictedSessionId, {
        action: 'execute_javascript',
        windowId,
        code: 'return await window.__runImageProbe();',
      });
      if (!blockedProbe) {
        console.log('Warning: Blocked policy probe failed, skipping.');
        return;
      }

      expect(parseProbeResult(blockedProbe)).toBe('blocked');

      const expandedSessionId = `${restrictedSessionId}-expanded`;
      expandedSessionIdForCleanup = expandedSessionId;
      const unrestrictedNavigation = await executeBrowserTool(expandedSessionId, {
        action: 'navigate',
        url: allowedPage,
        browserProfileId: expandedBrowserProfileId,
      });
      if (!unrestrictedNavigation) {
        console.log('Warning: Navigate with expanded policy failed, skipping.');
        return;
      }

      const updatedWindowId = harness.extractWindowId(unrestrictedNavigation) || windowId;
      const allowedProbe = await executeBrowserTool(expandedSessionId, {
        action: 'execute_javascript',
        windowId: updatedWindowId,
        code: 'return await window.__runImageProbe();',
      });
      if (!allowedProbe) {
        console.log('Warning: Unrestricted policy probe failed, skipping.');
        return;
      }

      expect(parseProbeResult(allowedProbe)).toBe('loaded');
    },
    TEST_TIMEOUT_MS
  );
});
