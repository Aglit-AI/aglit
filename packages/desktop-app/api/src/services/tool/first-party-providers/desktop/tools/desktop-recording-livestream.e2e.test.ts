import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';
import {
  AGENT_ID,
  callTool,
  delay,
  ensurePlaywrightBrowsersInstalled,
  launchDesktopApp,
  waitForAgentList,
  waitForCondition,
  waitForHealth,
  waitForSessionPath,
} from '../../../../../../../src/testing/desktop-app-e2e';

const YAHOO_URL = 'https://www.yahoo.com';

test.describe('Desktop recording with live stream', () => {
  test.setTimeout(240_000);

  test('records screen and captures browser live stream during navigation', async () => {
    ensurePlaywrightBrowsersInstalled();
    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    console.log(`[recording-test] Using userDataRoot=${userDataRoot}`);

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      const sessionId = `desktop-recording-${Date.now()}`;

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_desktop_window',
        args: {
          action: 'start_recording',
          display: 1,
        },
      });

      await delay(2000);

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_browser',
        args: {
          operation: 'navigate',
          url: YAHOO_URL,
        },
      });

      await delay(5000);

      await waitForCondition(async () => {
        const liveStreams = await callTool({
          baseUrl,
          agentId: AGENT_ID,
          sessionId,
          toolName: 'p1_system_view_live_streams',
        });

        const streams = liveStreams?.result?._meta?.result?.streams;
        if (!Array.isArray(streams)) {
          return false;
        }

        return streams.some(
          (stream: any) =>
            typeof stream?.latestFramePath === 'string' && stream.latestFramePath.length > 0 &&
            typeof stream?.frameCount === 'number' && stream.frameCount > 0
        );
      }, 45000, 2000);

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_desktop_window',
        args: {
          action: 'stop_recording',
        },
      });

      const sessionPath = await waitForSessionPath(userDataRoot, AGENT_ID, sessionId, 45000);
      const recordingsDir = path.join(sessionPath, 'desktop');
      const isVideoFile = (entry: string) => /\.(mov|mp4|webm|m4v|mpeg)$/i.test(entry);

      await waitForCondition(
        () => fs.existsSync(recordingsDir) && fs.readdirSync(recordingsDir).some(isVideoFile),
        60000,
        1000,
      );

      const recordingFiles = fs.readdirSync(recordingsDir).filter(isVideoFile).sort();
      expect(recordingFiles.length).toBeGreaterThan(0);
      const recordingPath = path.join(recordingsDir, recordingFiles[recordingFiles.length - 1]);
      const fileStats = fs.statSync(recordingPath);
      expect(fileStats.size).toBeGreaterThan(1024);
    } finally {
      await app.close();
      fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
