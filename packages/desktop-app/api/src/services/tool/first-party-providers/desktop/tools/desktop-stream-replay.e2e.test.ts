import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import { execFileSync } from 'child_process';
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

const TEXTEDIT_BUNDLE_ID = 'com.apple.TextEdit';

test.describe('Desktop stream replay', () => {
  test.setTimeout(180_000);

  test('captures replay video and snapshot metadata after session cancel', async () => {
    ensurePlaywrightBrowsersInstalled();
    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    console.log(`[desktop-test] Using userDataRoot=${userDataRoot}`);

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      const sessionId = `desktop-stream-${Date.now()}`;

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_desktop_app',
        args: {
          action: 'open',
          appId: TEXTEDIT_BUNDLE_ID,
          waitForLaunch: true,
          activateApp: false,
        },
      });

      await delay(5000);

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: 'p1_desktop_window',
        args: {
          action: 'view',
          appId: TEXTEDIT_BUNDLE_ID,
        },
      });

      await delay(2000);

      const cancelResponse = await fetch(
        `${baseUrl}/provider-invocations/sessions/${sessionId}/cancel?agentId=${encodeURIComponent(AGENT_ID)}`,
        { method: 'POST' },
      );
      expect(cancelResponse.ok, `Cancel session responded with ${cancelResponse.status}`).toBe(true);

      const sessionPath = await waitForSessionPath(userDataRoot, AGENT_ID, sessionId, 45000);
      console.log(`[desktop-test] Resolved session path: ${sessionPath}`);

      const recordingsDir = path.join(sessionPath, 'browser', 'recordings');
      const isVideoFile = (entry: string) => /\.(mov|mp4|webm|m4v|mpeg)$/i.test(entry);

      await waitForCondition(
        () =>
          fs.existsSync(recordingsDir) && fs.readdirSync(recordingsDir).some(isVideoFile),
        60000,
        1000,
      );

      const recordingFiles = fs.readdirSync(recordingsDir).filter(isVideoFile).sort();
      expect(recordingFiles.length).toBeGreaterThan(0);
      const recordingHostPath = path.join(recordingsDir, recordingFiles[recordingFiles.length - 1]);
      const fileStats = fs.statSync(recordingHostPath);
      expect(fileStats.size).toBeGreaterThan(1024);

      const liveStreamsPath = path.join(sessionPath, 'live-streams', 'state.json');
      await waitForCondition(() => fs.existsSync(liveStreamsPath), 30000, 500);

      const state = JSON.parse(fs.readFileSync(liveStreamsPath, 'utf8')) as Record<string, any>;
      const desktopSnapshot = Object.values(state).find(
        (entry: any) => entry?.streamType === 'desktop',
      ) as any;

      expect(desktopSnapshot, 'Desktop snapshot missing').toBeTruthy();
      expect(desktopSnapshot.status).toBe('ended');
      expect(desktopSnapshot.media?.kind).toBe('video');
      expect(desktopSnapshot.media?.path).toContain(
        `/sessions/${sessionId}/browser/recordings/${recordingFiles[recordingFiles.length - 1]}`,
      );
    } finally {
      try {
        execFileSync('osascript', ['-e', 'tell application "TextEdit" to quit'], {
          stdio: 'ignore',
        });
      } catch (error) {
        console.warn('⚠️ [desktop-stream-test] Failed to quit TextEdit:', error);
      }
      await app.close();
      fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
