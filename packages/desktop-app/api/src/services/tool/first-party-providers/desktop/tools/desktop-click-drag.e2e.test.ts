import { execFileSync } from 'child_process';

import fetch from 'node-fetch';
import { test, expect } from '@playwright/test';
import { createIpcFetch } from '@aglit-ai/sdk';

import {
  callTool,
  delay,
  ensurePlaywrightBrowsersInstalled,
  launchDesktopApp,
  waitForAgentList,
  waitForHealth,
  waitForSessionPath,
} from '../../../../../../../src/testing/desktop-app-e2e';

const TEXTEDIT_BUNDLE_ID = 'com.apple.TextEdit';
const TEXTEDIT_APP_NAME = 'TextEdit';
const ipcFetch = createIpcFetch();

test.describe('Desktop click-drag functionality', () => {
  test.skip(process.platform !== 'darwin', 'Desktop click-drag is only supported on macOS.');
  test.setTimeout(120_000);

  test('performs click-and-drag operation in TextEdit to select text', async () => {
    ensurePlaywrightBrowsersInstalled();

    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    const readinessAgentId = 'software-engineer-agent';
    const testAgentId = `desktop-click-drag-e2e-${Date.now()}`;
    const testAgentName = `Desktop Click Drag E2E ${Date.now()}`;
    const sessionId = `click-drag-${Date.now()}`;

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, readinessAgentId);

      // Create test agent with required tools
      const createAgentResponse = await fetch(`${baseUrl}/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: testAgentId,
          name: testAgentName,
          systemPrompt:
            'Specialist for testing desktop click-drag automation tools.',
          toolIds: [
            'p1_desktop',
            'p1_desktop',
            'p1_desktop',
          ],
        }),
      });

      expect(createAgentResponse.ok).toBe(true);

      // Ensure session directories are available
      const sessionPathPromise = waitForSessionPath(userDataRoot, testAgentId, sessionId, 60000);

      // Step 1: Open TextEdit
      console.log('Step 1: Opening TextEdit...');
      const openResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop',
        args: {
          action: 'open',
          appId: TEXTEDIT_BUNDLE_ID,
          appName: TEXTEDIT_APP_NAME,
          waitForLaunch: true,
          activateApp: true,
        },
      });

      const openMeta = openResult?.result?._meta ?? {};
      expect(openMeta.success).toBe(true);
      console.log('TextEdit opened successfully');

      await delay(2000);

      // Step 2: View TextEdit windows to get window ID and bounds
      console.log('Step 2: Viewing TextEdit windows...');
      const viewResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop',
        args: { action: 'view', appId: TEXTEDIT_BUNDLE_ID, format: 'png' },
      });

      const viewMeta = viewResult?.result?._meta as any;
      const windows = Array.isArray(viewMeta?.windows) ? viewMeta.windows : [];
      expect(windows.length).toBeGreaterThan(0);

      const primaryWindow = windows[0];
      const windowId = primaryWindow?.windowId;
      const windowBounds = primaryWindow?.bounds;
      expect(typeof windowId).toBe('number');
      expect(windowBounds).toBeDefined();

      console.log(`Found window ID: ${windowId}`);
      console.log(`Window bounds: x:${windowBounds.x}, y:${windowBounds.y}, ${windowBounds.width}x${windowBounds.height}`);

      // Step 3: Type some text into TextEdit
      console.log('Step 3: Typing text into TextEdit...');
      const typeResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop',
        args: {
          action: 'type',
          appId: TEXTEDIT_BUNDLE_ID,
          windowId: windowId,
          text: 'Hello World - Testing Click and Drag Selection',
        },
      });

      expect(typeResult?.result?.isError).not.toBe(true);
      console.log('Text typed successfully');

      await delay(1000);

      // Step 4: Click at start of text and drag to select
      console.log('Step 4: Performing click-and-drag to select text...');

      // Calculate coordinates for text selection within the window
      // Start near left edge of text area, drag to right
      const startX = 50;  // Start position (left side of text area)
      const startY = 80;  // Y position in text area
      const endX = 300;   // End position (right side to select text)
      const endY = 80;    // Same Y for horizontal selection

      const dragResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop',
        args: {
          action: 'click',
          appId: TEXTEDIT_BUNDLE_ID,
          windowId: windowId,
          x: startX,
          y: startY,
          dragToX: endX,
          dragToY: endY,
          release: true,  // Release the mouse after drag (default behavior)
        },
      });

      // Verify the drag operation completed successfully
      expect(dragResult?.result?.isError).not.toBe(true);
      const dragContent = dragResult?.result?.content?.[0]?.text ?? '';
      expect(dragContent).toContain('Drag performed');

      const dragMeta = dragResult?.result?._meta ?? {};
      expect(dragMeta.clickType).toBe('drag');
      expect(dragMeta.dragTo).toBeDefined();
      expect(dragMeta.released).toBe(true);

      console.log('Click-and-drag operation completed successfully');
      console.log(`Drag from (${dragMeta.screenCoordinates?.x}, ${dragMeta.screenCoordinates?.y}) to (${dragMeta.dragTo?.screenCoordinates?.x}, ${dragMeta.dragTo?.screenCoordinates?.y})`);

      await delay(500);

      // Verify session path was created
      await sessionPathPromise;
      console.log('Session artifacts created');

      console.log('\nTest Summary:');
      console.log('  - Open TextEdit application');
      console.log('  - View windows and get window ID');
      console.log('  - Type text into TextEdit');
      console.log('  - Perform click-and-drag to select text');
    } finally {
      // Cleanup: Close TextEdit
      try {
        execFileSync('osascript', ['-e', `tell application "TextEdit" to quit saving no`], {
          timeout: 5000,
        });
      } catch (error) {
        console.warn('Failed to close TextEdit:', error);
      }

      // Close the app
      await app?.close().catch(console.error);
    }
  });

  test('validates drag parameters are provided together', async () => {
    ensurePlaywrightBrowsersInstalled();

    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    const readinessAgentId = 'software-engineer-agent';
    const testAgentId = `desktop-drag-validation-e2e-${Date.now()}`;
    const testAgentName = `Desktop Drag Validation E2E ${Date.now()}`;
    const sessionId = `drag-validation-${Date.now()}`;

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, readinessAgentId);

      // Create test agent
      const createAgentResponse = await fetch(`${baseUrl}/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: testAgentId,
          name: testAgentName,
          systemPrompt: 'Specialist for testing drag validation.',
          toolIds: ['p1_desktop', 'p1_desktop'],
        }),
      });

      expect(createAgentResponse.ok).toBe(true);
      await waitForSessionPath(userDataRoot, testAgentId, sessionId, 60000);

      // Open TextEdit
      console.log('Opening TextEdit for validation test...');
      await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop',
        args: {
          action: 'open',
          appId: TEXTEDIT_BUNDLE_ID,
          waitForLaunch: true,
        },
      });

      await delay(2000);

      // Try to click with only dragToX (should fail validation)
      console.log('Testing validation: dragToX without dragToY...');
      const response = await ipcFetch(
        `http://ipc/agents/${encodeURIComponent(testAgentId)}/tools/execute`,
        {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `validation-test-${Date.now()}`,
          params: {
            name: 'p1_desktop',
            arguments: {
              action: 'click',
              appId: TEXTEDIT_BUNDLE_ID,
              x: 100,
              y: 100,
              dragToX: 200,  // Only dragToX, missing dragToY
            },
          },
          _meta: {
            sessionId,
            conversationSessionId: sessionId,
            stream: false,
            agentVersion: 'latest',
          },
        }),
      }
      );

      const payload = await response.json();
      // Should return error about missing dragToY
      expect(payload?.result?.isError).toBe(true);
      const errorContent = payload?.result?.content?.[0]?.text ?? '';
      expect(errorContent).toContain('dragToX and dragToY must both be provided together');
      console.log('Validation error correctly returned');

    } finally {
      // Cleanup
      try {
        execFileSync('osascript', ['-e', `tell application "TextEdit" to quit saving no`], {
          timeout: 5000,
        });
      } catch (error) {
        console.warn('Failed to close TextEdit:', error);
      }

      await app?.close().catch(console.error);
    }
  });
});
