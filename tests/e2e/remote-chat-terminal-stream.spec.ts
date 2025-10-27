import fs from 'fs';
import fetch from 'node-fetch';
import { test, expect } from '@playwright/test';

import {
  AGENT_ID,
  callTool,
  delay,
  ensurePlaywrightBrowsersInstalled,
  launchDesktopApp,
  waitForAgentList,
  waitForHealth,
} from './utils/desktop-app';

ensurePlaywrightBrowsersInstalled();

test.describe('Remote chat terminal stream', () => {
  test.setTimeout(240_000);

  test('renders terminal output for existing session', async ({ page }) => {
    const { app, serverPort, remoteAccessPort, userDataRoot } = await launchDesktopApp({
      extraEnv: {
        APP_DOMAIN: 'localhost',
        AGLIT_ALLOW_LOCAL_REMOTE_CHAT: '1',
      },
    });

    const baseUrl = `http://localhost:${serverPort}`;
    const remoteChatBaseUrl = `http://localhost:${remoteAccessPort}`;

    try {
      await waitForHealth(baseUrl);
      await waitForHealth(remoteChatBaseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      // Enable public chat with terminal streams visible and API key disabled for testing.
      const configureResponse = await fetch(`${baseUrl}/remote-access/configure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: AGENT_ID,
          type: 'public-chat',
        }),
      });
      const configurePayload = await configureResponse.json();
      expect(configureResponse.ok, JSON.stringify(configurePayload, null, 2)).toBe(true);
      expect(configurePayload?.success).toBe(true);

      const updateConfigResponse = await fetch(
        `${baseUrl}/remote-access/agent/${AGENT_ID}/chat-config`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            showBrowserStream: true,
            showTerminalStream: true,
            hideToolUse: true,
            requireApiKey: false,
          }),
        },
      );
      const updateConfigPayload = await updateConfigResponse.json();
      expect(updateConfigResponse.ok, JSON.stringify(updateConfigPayload, null, 2)).toBe(true);
      expect(updateConfigPayload?.success).toBe(true);

      const verifyConfigResponse = await fetch(
        `${baseUrl}/remote-access/agent/${AGENT_ID}/chat-config`,
        { method: 'GET' },
      );
      const verifyConfigPayload = await verifyConfigResponse.json();
      expect(verifyConfigResponse.ok, JSON.stringify(verifyConfigPayload, null, 2)).toBe(true);
      expect(verifyConfigPayload?.config?.requireApiKey).toBe(false);

      const sessionId = `remote-chat-terminal-${Date.now()}`;

      const openResult = await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: '1p_terminal_open_terminal',
        args: { headless: true },
      });

      const terminalSessionId =
        openResult?.result?._meta?.sessionId ?? openResult?.result?._meta?.session_id;
      expect(terminalSessionId, 'Missing terminalSessionId from open_terminal').toBeTruthy();

      await delay(1500);

      const marker = `REMOTE_CHAT_MARKER_${Date.now()}`;
      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: '1p_terminal_terminal_type',
        args: {
          terminal_session_id: terminalSessionId,
          text_to_be_typed: `echo ${marker}\r`,
        },
        meta: {
          source: 'agent',
          toolSource: 'agent',
          terminalSessionId,
        },
        context: {
          sessionId: terminalSessionId,
        },
      });

      await delay(2000);

      const postSnapshotConfigResponse = await fetch(
        `${baseUrl}/remote-access/agent/${AGENT_ID}/chat-config`,
        { method: 'GET' },
      );
      const postSnapshotConfigPayload = await postSnapshotConfigResponse.json();
      expect(
        postSnapshotConfigResponse.ok,
        JSON.stringify(postSnapshotConfigPayload, null, 2),
      ).toBe(true);
      console.log('postSnapshotConfig', JSON.stringify(postSnapshotConfigPayload, null, 2));
      const terminalSnapshotsForSession =
        postSnapshotConfigPayload?.config?.terminalSnapshotsBySession?.[sessionId];
      const normalizedSnapshots: any[] = [];
      if (Array.isArray(terminalSnapshotsForSession)) {
        normalizedSnapshots.push(
          ...terminalSnapshotsForSession.filter(
            snapshot => snapshot && snapshot.sessionId === sessionId,
          ),
        );
      } else if (terminalSnapshotsForSession && typeof terminalSnapshotsForSession === 'object') {
        normalizedSnapshots.push(
          ...Object.values(terminalSnapshotsForSession).filter(
            snapshot => snapshot && snapshot.sessionId === sessionId,
          ),
        );
      }

      if (normalizedSnapshots.length === 0) {
        const legacySnapshots = Array.isArray(
          postSnapshotConfigPayload?.config?.terminalSnapshots,
        )
          ? postSnapshotConfigPayload.config.terminalSnapshots.filter(
              (snapshot: any) => snapshot?.sessionId === sessionId,
            )
          : [];
        normalizedSnapshots.push(...legacySnapshots);
      }

      expect(normalizedSnapshots.length).toBeGreaterThan(0);

      const remoteChatUrl = `${remoteChatBaseUrl}/chat?agentId=${AGENT_ID}&sessionId=${sessionId}`;

      await page.goto(remoteChatUrl, { waitUntil: 'networkidle' });

      const iframeCount = await page.locator('iframe[title="Remote Agent Chat"]').count();
      let expandButton: ReturnType<typeof page.getByRole>;
      let terminalLocator: ReturnType<typeof page.locator>;

      if (iframeCount > 0) {
        const frameLocator = page.frameLocator('iframe[title="Remote Agent Chat"]');
        expandButton = frameLocator.getByRole('button', { name: 'Expand stream' });
        terminalLocator = frameLocator.locator('.xterm-rows');
      } else {
        expandButton = page.getByRole('button', { name: 'Expand stream' });
        terminalLocator = page.locator('.xterm-rows');
      }

      await expandButton.first().waitFor({ timeout: 30_000 });
      await expandButton.first().click();

      await terminalLocator.waitFor({ timeout: 30_000 });

      await expect
        .poll(async () => (await terminalLocator.innerText()).replace(/\s+/g, ' '))
        .toContain(marker);
    } finally {
      await app.close();
      // fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
