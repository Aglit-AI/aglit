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
} from '../../../../src/testing/desktop-app-e2e';

ensurePlaywrightBrowsersInstalled();

test.describe('Remote chat terminal stream', () => {
  test.setTimeout(240_000);

  test('renders terminal output for existing session', async ({ page }) => {
    const { app, serverPort, remoteAccessPort, userDataRoot } = await launchDesktopApp({
      extraEnv: {
        APP_DOMAIN: 'localhost',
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
        toolName: 'p1_terminal_session',
        args: { action: 'open', headless: true },
      });

      const terminalSessionId =
        openResult?.result?._meta?.windowId ?? openResult?.result?._meta?.window_id;
      expect(terminalSessionId, 'Missing terminalSessionId from terminal_session open').toBeTruthy();

      await delay(1500);

      const marker = `REMOTE_CHAT_MARKER_${Date.now()}`;
      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_terminal_session',
        args: {
          action: 'type',
          windowId: terminalSessionId,
          text: `echo ${marker}`,
          submit_command: true,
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
      expect(postSnapshotConfigPayload?.config?.terminalSnapshotsBySession).toBeUndefined();
      expect(postSnapshotConfigPayload?.config?.browserSnapshotsBySession).toBeUndefined();

      const remoteChatUrl = `${remoteChatBaseUrl}/remote-access/public?agentId=${AGENT_ID}&sessionId=${sessionId}`;

      await page.goto(remoteChatUrl, { waitUntil: 'domcontentloaded' });

      const iframeCount = await page.locator('iframe[title="Remote Agent Chat"]').count();
      const frameLocator = iframeCount > 0 ? page.frameLocator('iframe[title="Remote Agent Chat"]') : null;
      const expandButtonLocator = frameLocator
        ? frameLocator.getByRole('button', { name: /expand stream/i })
        : page.getByRole('button', { name: /expand stream/i });

      if ((await expandButtonLocator.count()) > 0) {
        await expandButtonLocator.first().click().catch(() => undefined);
      }

      if (frameLocator) {
        await expect(frameLocator.locator('body')).toContainText(marker, { timeout: 30_000 });
      } else {
        await expect(page.locator('body')).toContainText(marker, { timeout: 30_000 });
      }
    } finally {
      await app.close();
      // fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
