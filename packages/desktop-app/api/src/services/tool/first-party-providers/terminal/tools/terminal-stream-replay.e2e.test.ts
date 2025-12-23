import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import { test, expect } from '@playwright/test';
import {
  AGENT_ID,
  callTool,
  delay,
  launchDesktopApp,
  waitForAgentList,
  waitForCondition,
  waitForHealth,
  waitForSessionPath,
} from '../../../../../../../src/testing/desktop-app-e2e';

const TERMINAL_MARKER = 'terminal-e2e-test';

test.describe('Terminal stream replay', () => {
  test.setTimeout(180_000);

  test('persists backlog text after terminal close and session cancel', async () => {
    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    console.log(`[terminal-test] Using userDataRoot=${userDataRoot}`);

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      const sessionId = `terminal-stream-${Date.now()}`;

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_terminal',
        args: {
          action: 'open',
          headless: true,
        },
      });

      await delay(2000);

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_terminal',
        args: {
          action: 'type',
          text: `printf '${TERMINAL_MARKER}\\n'`,
          submit_command: true,
        },
      });

      await delay(1000);

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_terminal',
        args: { action: 'list' },
      });

      await delay(2000);

      const cancelResponse = await fetch(
        `${baseUrl}/provider-invocations/sessions/${sessionId}/cancel?agentId=${encodeURIComponent(AGENT_ID)}`,
        { method: 'POST' },
      );
      expect(cancelResponse.ok, `Cancel session responded with ${cancelResponse.status}`).toBe(true);

      const sessionPath = await waitForSessionPath(userDataRoot, AGENT_ID, sessionId, 45000);
      console.log(`[terminal-test] Resolved session path: ${sessionPath}`);

      const liveStreamsPath = path.join(sessionPath, 'live-streams', 'state.json');
      await waitForCondition(() => fs.existsSync(liveStreamsPath), 30000, 500);

      const state = JSON.parse(fs.readFileSync(liveStreamsPath, 'utf8')) as Record<string, any>;
      const terminalSnapshot = Object.values(state).find(
        (entry: any) => entry?.streamType === 'terminal',
      ) as any;

      expect(terminalSnapshot, 'Terminal snapshot missing').toBeTruthy();
      expect(terminalSnapshot.status).toBe('ended');
      expect(terminalSnapshot.media?.kind).toBe('text');
      expect(terminalSnapshot.media?.text).toContain(TERMINAL_MARKER);
    } finally {
      await app.close();
      fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
