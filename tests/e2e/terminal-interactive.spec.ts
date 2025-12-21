import fs from 'fs';
import fetch from 'node-fetch';
import { test, expect } from '@playwright/test';

import {
  AGENT_ID,
  callTool,
  delay,
  launchDesktopApp,
  waitForAgentList,
  waitForHealth,
} from './utils/desktop-app';

const USER_INPUT_MARKER = 'terminal-interactive-e2e';

test.describe('Terminal interactive typing', () => {
  test.setTimeout(180_000);

  test('records user-initiated typing as user timeline activity', async () => {
    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      const sessionId = `terminal-interactive-${Date.now()}`;

      const openResult = await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_terminal_session',
        args: { action: 'open', headless: true },
      });

      const terminalSessionId =
        openResult?.result?._meta?.windowId ?? openResult?.result?._meta?.window_id;
      expect(
        terminalSessionId,
        'Terminal session ID missing from terminal_session open response'
      ).toBeTruthy();

      await delay(1000);

      const marker = `${USER_INPUT_MARKER}-${Date.now()}`;
      const typedText = `printf '${marker}'`;

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_terminal_session',
        args: {
          action: 'type',
          text: typedText,
          submit_command: true,
          windowId: terminalSessionId,
          __userInitiated: true,
        },
        meta: {
          source: 'user',
          toolSource: 'user',
          terminalSessionId,
        },
        context: {
          sessionId: terminalSessionId,
        },
      });

      await delay(500);

      const sanitizedDisplay = `printf '${marker}'`;
      const userMessageContent = `⌨️ Typed in terminal:\n\n\`\`\`terminal\n${sanitizedDisplay}\n\`\`\``;

      const userMessageResponse = await fetch(`${baseUrl}/sessions/${sessionId}/user-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: AGENT_ID,
          content: userMessageContent,
          metadata: {
            source: 'user',
            action: 'type',
            toolName: 'p1_terminal_session',
            terminalSessionId,
            rawInput: `${typedText}\r`,
          },
        }),
      });
      expect(
        userMessageResponse.ok,
        `Logging user message failed with status ${userMessageResponse.status}`,
      ).toBe(true);

      await delay(2000);

      const conversationResponse = await fetch(
        `${baseUrl}/sessions/${sessionId}?agentId=${encodeURIComponent(AGENT_ID)}`,
      );
      const payload = await conversationResponse.json();

      expect(payload.success, 'Conversation fetch failed').toBe(true);
      const conversation = payload.conversation;
      expect(conversation, 'Conversation payload missing').toBeTruthy();

      const messages: any[] = Array.isArray(conversation?.messages)
        ? conversation.messages
        : [];
      const userMessage = messages.find(
        message =>
          message?.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.includes(marker),
      );
      expect(userMessage, 'User message reflecting typed input not found').toBeTruthy();

      const toolExecutions: any[] = Array.isArray(conversation?.toolExecutions)
        ? conversation.toolExecutions
        : [];
      const typeExecution = toolExecutions.find(
        execution => execution?.toolName === 'p1_terminal_session',
      );
      expect(typeExecution, 'terminal_session tool execution missing').toBeTruthy();

      const toolSource =
        typeExecution?.metadata?.source || typeExecution?.result?._meta?.source || null;
      expect(
        typeof toolSource === 'string' && toolSource.toLowerCase(),
        'Expected tool execution to be marked as user initiated',
      ).toBe('user');
    } finally {
      await app.close();
      fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
