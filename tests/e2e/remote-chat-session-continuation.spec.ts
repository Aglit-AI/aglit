import fs from 'fs';
import path from 'path';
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
  waitForCondition,
} from './utils/desktop-app';

ensurePlaywrightBrowsersInstalled();

const configureRemoteChat = async (baseUrl: string) => {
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
};

const createTerminalSnapshot = async (
  baseUrl: string,
  sessionId: string,
  marker: string,
) => {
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

  await callTool({
    baseUrl,
    agentId: AGENT_ID,
    sessionId,
    toolName: '1p_terminal_terminal_type',
    args: {
      terminal_id: terminalSessionId,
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
};

test.describe('Remote chat session history', () => {
  test.setTimeout(240_000);

  test('continues existing session history and reuses session when sending messages', async ({ page }) => {
    const { app, serverPort, remoteAccessPort, userDataRoot } = await launchDesktopApp({
      extraEnv: {
        APP_DOMAIN: 'localhost',
        AGLIT_ALLOW_LOCAL_REMOTE_CHAT: '1',
      },
    });

    const baseUrl = `http://localhost:${serverPort}`;
    const remoteChatBaseUrl = `http://localhost:${remoteAccessPort}`;
    const sessionId = `remote-chat-session-${Date.now()}`;
    const marker = `REMOTE_CHAT_MARKER_${Date.now()}`;

    try {
      await waitForHealth(baseUrl);
      await waitForHealth(remoteChatBaseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      await configureRemoteChat(baseUrl);
      await createTerminalSnapshot(baseUrl, sessionId, marker);

      const remoteChatUrl = `${remoteChatBaseUrl}/remote-access/public?agentId=${AGENT_ID}&sessionId=${sessionId}`;
      await page.goto(remoteChatUrl, { waitUntil: 'domcontentloaded' });

      await expect(page.locator('body')).toContainText(marker, { timeout: 30_000 });

      const message = `Hello from existing session ${Date.now()}`;
      const textbox = page.locator('textarea[placeholder^="Try asking"]').first();
      await textbox.click();
      await textbox.fill(message);

      const sendButton = page.getByRole('button', { name: /send follow-up/i });
      await expect(sendButton).toBeEnabled();
      await sendButton.click();

      await expect(page.locator('body')).toContainText(message, { timeout: 30_000 });

      await delay(1000);

      const conversationPath = path.join(
        userDataRoot,
        'agents',
        AGENT_ID,
        'sessions',
        sessionId,
        'conversation.jsonl',
      );

      await waitForCondition(() => fs.existsSync(conversationPath), 10_000, 200);
      const conversation = fs.readFileSync(conversationPath, 'utf-8');
      expect(conversation).toContain(message);
      expect(conversation).toContain(marker);
    } finally {
      await app.close();
    }
  });

  test('fork session clones history into a new session', async ({ page }) => {
    const { app, serverPort, remoteAccessPort, userDataRoot } = await launchDesktopApp({
      extraEnv: {
        APP_DOMAIN: 'localhost',
        AGLIT_ALLOW_LOCAL_REMOTE_CHAT: '1',
      },
    });

    const baseUrl = `http://localhost:${serverPort}`;
    const remoteChatBaseUrl = `http://localhost:${remoteAccessPort}`;
    const originalSessionId = `remote-chat-session-${Date.now()}`;
    const marker = `REMOTE_CHAT_MARKER_${Date.now()}`;

    try {
      await waitForHealth(baseUrl);
      await waitForHealth(remoteChatBaseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      await configureRemoteChat(baseUrl);
      await createTerminalSnapshot(baseUrl, originalSessionId, marker);

      const forkUrl = `${remoteChatBaseUrl}/remote-access/public?agentId=${AGENT_ID}&forkSession=${originalSessionId}`;
      const initResponsePromise = page.waitForResponse(response => {
        return response.url().includes('/sessions/init') && response.request().method() === 'POST';
      });

      await page.goto(forkUrl, { waitUntil: 'domcontentloaded' });
      const initResponse = await initResponsePromise;
      const initPayload = await initResponse.json();
      const forkedSessionId = initPayload?.sessionId;
      expect(forkedSessionId, 'session init should return a new session id').toBeTruthy();
      expect(forkedSessionId).not.toBe(originalSessionId);

      await expect(page.locator('body')).toContainText(marker, { timeout: 30_000 });

      const message = `Hello from fork ${Date.now()}`;
      const textbox = page.locator('textarea[placeholder^="Try asking"]').first();
      await textbox.click();
      await textbox.fill(message);

      const sendButton = page.getByRole('button', { name: /send follow-up/i });
      await expect(sendButton).toBeEnabled();
      await sendButton.click();

      await expect(page.locator('body')).toContainText(message, { timeout: 30_000 });

      await delay(1000);

      const forkConversationPath = path.join(
        userDataRoot,
        'agents',
        AGENT_ID,
        'sessions',
        forkedSessionId,
        'conversation.jsonl',
      );
      await waitForCondition(() => fs.existsSync(forkConversationPath), 10_000, 200);
      const forkConversation = fs.readFileSync(forkConversationPath, 'utf-8');
      expect(forkConversation).toContain(message);

      const configResponse = await fetch(
        `${baseUrl}/remote-access/agent/${AGENT_ID}/chat-config`,
        { method: 'GET' },
      );
      const configPayload = await configResponse.json();
      expect(configResponse.ok, JSON.stringify(configPayload, null, 2)).toBe(true);

      expect(configPayload?.config?.terminalSnapshotsBySession).toBeUndefined();
      expect(configPayload?.config?.browserSnapshotsBySession).toBeUndefined();

      const historyResponse = await fetch(
        `${remoteChatBaseUrl}/remote-access/public/api/sessions/${forkedSessionId}/history?agentId=${AGENT_ID}`,
        { method: 'GET' },
      );
      const historyPayload = await historyResponse.json();
      expect(historyResponse.ok, JSON.stringify(historyPayload, null, 2)).toBe(true);

      const historyContent = JSON.stringify(historyPayload);
      expect(historyContent).toContain(marker);
    } finally {
      await app.close();
    }
  });
});
