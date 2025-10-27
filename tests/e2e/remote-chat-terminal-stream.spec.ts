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
    console.log('userDataRoot', userDataRoot);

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

      const sessionCheckResponse = await fetch(
        `${remoteChatBaseUrl}/chat/session?agentId=${AGENT_ID}&sessionId=${sessionId}`,
        {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' },
        },
      );
      const sessionCheckPayload = await sessionCheckResponse.json();
      console.log('Session check payload', sessionCheckPayload);

      const htmlResponse = await fetch(
        `${remoteChatBaseUrl}/chat?agentId=${AGENT_ID}&sessionId=${sessionId}`,
        {
          method: 'GET',
          headers: { Accept: 'text/html' },
        },
      );
      console.log('HTML status', htmlResponse.status);
      const htmlSnippet = await htmlResponse.text();
      console.log('HTML snippet', htmlSnippet.slice(0, 500));

      await page.goto(remoteChatUrl, { waitUntil: 'networkidle' });

      const frameInfo = page.frames().map(frame => ({
        name: frame.name(),
        url: frame.url(),
      }));
      console.log('Frame list', frameInfo);
      const iframeCount = await page.locator('iframe[title="Remote Agent Chat"]').count();
      console.log('Iframe count', iframeCount);
      const bodyText = await page.locator('body').innerText();
      console.log('Body text sample', bodyText.slice(0, 200));

      const frameLocator = page.frameLocator('iframe[title="Remote Agent Chat"]');
      const expandButton = frameLocator.getByRole('button', { name: 'Expand stream' });
      const expandCount = await expandButton.count();
      console.log('Expand stream button count', expandCount);
      for (let index = 0; index < expandCount; index += 1) {
        const isVisible = await expandButton.nth(index).isVisible().catch(() => false);
        console.log(`button[${index}] visible=${isVisible}`);
      }
      await expandButton.first().waitFor({ timeout: 30_000 });
      await expandButton.first().click();

      const terminalLocator = frameLocator.locator('.xterm-rows');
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
