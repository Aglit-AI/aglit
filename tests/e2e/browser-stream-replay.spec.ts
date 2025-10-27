import http from 'http';
import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import { test, expect } from '@playwright/test';
import { buildReplaySnapshot } from '../../packages/desktop-app/api/src/streams/replay-snapshot';
import {
  AGENT_ID,
  callTool,
  createFixtureServer,
  delay,
  ensurePlaywrightBrowsersInstalled,
  launchDesktopApp,
  waitForAgentList,
  waitForCondition,
  waitForHealth,
  waitForSessionPath,
} from './utils/desktop-app';

test.describe('Browser stream replay', () => {
  test.setTimeout(180_000);

  test('generates a replay video and network log when session stops', async () => {
    ensurePlaywrightBrowsersInstalled();
    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    console.log(`[test] Using userDataRoot=${userDataRoot}`);

    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Browser Stream Replay Fixture</title>
          <script>
            window.addEventListener('load', () => {
              fetch('/data.json')
                .then(resp => resp.json())
                .then(data => {
                  const div = document.createElement('div');
                  div.id = 'result';
                  div.textContent = data.message;
                  document.body.appendChild(div);
                });
            });
          </script>
        </head>
        <body>
          <h1>E2E Browser Stream Fixture</h1>
        </body>
      </html>
    `;

    let fixtureServer: http.Server | null = null;
    let fixtureUrl = '';

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      const { server, url } = await createFixtureServer((req, res) => {
        if (!req.url) {
          res.statusCode = 404;
          res.end();
          return;
        }

        if (req.url === '/' || req.url.startsWith('/index')) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(html);
          return;
        }

        if (req.url === '/data.json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'stream-test' }));
          return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      });

      fixtureServer = server;
      fixtureUrl = url;

      const sessionId = `browser-stream-${Date.now()}`;

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: '1p_browser_navigate',
        args: {
          url: fixtureUrl,
          sessionId,
        },
      });

      await delay(5000);

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: '1p_browser_close_browser',
        args: {},
      });

      const sessionPath = await waitForSessionPath(userDataRoot, AGENT_ID, sessionId);
      console.log(`[test] Resolved session path: ${sessionPath}`);

      const recordingsDir = path.join(sessionPath, 'browser', 'recordings');
      const networkSummaryPath = path.join(sessionPath, 'browser', 'network-logs.json');

      const isVideoFile = (entry: string) => /\.(mov|mp4|webm|m4v|mpeg)$/i.test(entry);

      await waitForCondition(
        () =>
          fs.existsSync(recordingsDir) &&
          fs.readdirSync(recordingsDir).some(isVideoFile),
        45000,
        1000
      );

      await waitForCondition(() => fs.existsSync(networkSummaryPath), 20000, 500);

      const summary = JSON.parse(fs.readFileSync(networkSummaryPath, 'utf8'));
      expect(Array.isArray(summary)).toBe(true);
      expect(summary.length).toBeGreaterThan(0);
      const sawFixtureRequest = summary.some(
        (entry: any) => typeof entry?.url === 'string' && entry.url.includes('/data.json')
      );
      expect(sawFixtureRequest).toBe(true);

      const recordingFiles = fs
        .readdirSync(recordingsDir)
        .filter(isVideoFile)
        .sort();
      expect(recordingFiles.length).toBeGreaterThan(0);

      const recordingHostPath = path.join(recordingsDir, recordingFiles[recordingFiles.length - 1]);
      const recordingStat = fs.statSync(recordingHostPath);
      expect(recordingStat.size).toBeGreaterThan(1024);

      const thumbnailFile = fs
        .readdirSync(recordingsDir)
        .find(file => file.startsWith('thumbnail-') && file.endsWith('.png'));

      const snapshot = buildReplaySnapshot({
        streamType: 'browser',
        title: 'Browser',
        toolName: 'Browser',
        statusWithoutRecording: 'ended',
        statusMessage: 'Browser session ended',
        recordingInfo: {
          recordingPath: `aglit-session://agents/${AGENT_ID}/sessions/${sessionId}/browser/recordings/${recordingFiles[recordingFiles.length - 1]}`,
          thumbnailPath: thumbnailFile
            ? `aglit-session://agents/${AGENT_ID}/sessions/${sessionId}/browser/recordings/${thumbnailFile}`
            : undefined,
        },
        existingMedia: null,
      });

      expect(snapshot.kind).toBe('recording');
      expect(snapshot.update.media.kind).toBe('video');
      expect(snapshot.update.media.path).toContain(
        `/sessions/${sessionId}/browser/recordings/${recordingFiles[recordingFiles.length - 1]}`
      );
    } finally {
      if (fixtureServer) {
        await new Promise<void>(resolve => fixtureServer!.close(() => resolve()));
      }
      await app.close();
      fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
