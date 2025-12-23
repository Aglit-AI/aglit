import fs from 'fs';
import { execFileSync } from 'child_process';

import fetch from 'node-fetch';
import { test, expect } from '@playwright/test';

import {
  callTool,
  delay,
  ensurePlaywrightBrowsersInstalled,
  launchDesktopApp,
  waitForAgentList,
  waitForHealth,
  waitForSessionPath,
} from '../../../../../../../src/testing/desktop-app-e2e';

const FREECAD_APP_NAME = 'FreeCAD';

const resolveFreeCADBundleId = (): string => {
  try {
    const result = execFileSync('osascript', ['-e', 'id of application "FreeCAD"'], {
      encoding: 'utf8',
    }).trim();
    if (result) {
      return result;
    }
  } catch (error) {
    console.warn('[desktop-window-positioning-test] Failed to query FreeCAD bundle ID:', error);
  }

  if (fs.existsSync('/Applications/FreeCAD.app')) {
    return 'org.freecadweb.FreeCAD';
  }

  throw new Error(
    'FreeCAD must be installed in /Applications for this test. Download from https://www.freecad.org/downloads.php.'
  );
};

test.describe('Desktop window positioning and menu selection', () => {
  test.skip(process.platform !== 'darwin', 'Desktop window positioning is only supported on macOS.');
  test.setTimeout(120_000);

  test('moves FreeCAD window on-screen and opens file dialog', async () => {
    ensurePlaywrightBrowsersInstalled();

    const freecadBundleId = resolveFreeCADBundleId();

    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    const readinessAgentId = 'software-engineer-agent';
    const testAgentId = `desktop-window-pos-e2e-${Date.now()}`;
    const testAgentName = `Desktop Window Positioning E2E ${Date.now()}`;
    const sessionId = `window-pos-${Date.now()}`;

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
            'Specialist for testing desktop window positioning and menu automation tools.',
          toolIds: [
            'p1_desktop_app',
            'p1_desktop_window',
            'p1_desktop_input',
            'p1_desktop_window',
          ],
        }),
      });

      expect(createAgentResponse.ok).toBe(true);

      // Ensure session directories are available
      const sessionPathPromise = waitForSessionPath(userDataRoot, testAgentId, sessionId, 60000);

      // Step 1: Open FreeCAD
      console.log('📍 TEST 1: Opening FreeCAD...');
      const openResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_app',
        args: {
          action: 'open',
          appId: freecadBundleId,
          appName: FREECAD_APP_NAME,
          waitForLaunch: true,
          activateApp: true,
        },
      });

      const openMeta = openResult?.result?._meta ?? {};
      expect(openMeta.success).toBe(true);
      console.log('✅ FreeCAD opened successfully');

      await delay(2000);

      // Step 2: View application windows to get window ID and bounds
      console.log('📍 TEST 2: Viewing FreeCAD windows...');
      const viewResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: { action: 'view', appId: freecadBundleId, format: 'png' },
      });

      const viewMeta = viewResult?.result?._meta as any;
      const windows = Array.isArray(viewMeta?.windows) ? viewMeta.windows : [];
      expect(windows.length).toBeGreaterThan(0);

      const primaryWindow = windows[0];
      const windowId = primaryWindow?.windowId;
      const originalBounds = primaryWindow?.bounds;
      expect(typeof windowId).toBe('number');
      expect(originalBounds).toBeDefined();

      console.log(`✅ Found window ID: ${windowId}`);
      console.log(`   Original bounds: x:${originalBounds.x}, y:${originalBounds.y}, ${originalBounds.width}x${originalBounds.height}`);

      // Step 3: Move window to a known on-screen position
      console.log('📍 TEST 3: Moving window on-screen...');
      const newX = 50;
      const newY = 100;

      const moveResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: {
          action: 'update_bounds',
          appId: freecadBundleId,
          windowId: windowId,
          x: newX,
          y: newY,
          ensureVisible: true,
        },
      });

      expect(moveResult?.result?.isError).not.toBe(true);
      const moveMeta = moveResult?.result?._meta ?? {};
      const movedBounds = moveMeta.result?.bounds ?? moveMeta.newBounds;
      expect(movedBounds).toBeDefined();
      console.log(`✅ Window moved to: x:${movedBounds.x}, y:${movedBounds.y}`);

      // Verify window actually moved (allowing for ensureVisible adjustments)
      expect(moveMeta.newBounds.x).toBeGreaterThanOrEqual(0);
      expect(moveMeta.newBounds.y).toBeGreaterThanOrEqual(0);

      await delay(1000);

      // Step 4: Verify window position by viewing again
      console.log('📍 TEST 4: Verifying window moved...');
      const verifyResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: { action: 'view', appId: freecadBundleId, format: 'png' },
      });

      const verifyMeta = verifyResult?.result?._meta as any;
      const verifyWindows = Array.isArray(verifyMeta?.windows) ? verifyMeta.windows : [];
      expect(verifyWindows.length).toBeGreaterThan(0);

      const verifyBounds = verifyWindows[0]?.bounds;
      expect(verifyBounds.x).toBeGreaterThanOrEqual(0); // Should be on-screen
      expect(verifyBounds.y).toBeGreaterThanOrEqual(0);
      console.log(`✅ Verified position: x:${verifyBounds.x}, y:${verifyBounds.y}`);

      // Step 5: Test click now that window is on-screen
      console.log('📍 TEST 5: Testing click on window...');
      const clickResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_input',
        args: {
          action: 'click',
          appId: freecadBundleId,
          windowId: windowId,
          x: 100,
          y: 80,
        },
      });

      // Click should succeed (not return coordinate validation error)
      expect(clickResult?.result?.isError).not.toBe(true);
      const clickContent = clickResult?.result?.content?.[0]?.text ?? '';
      expect(clickContent).not.toContain('Invalid coordinates');
      console.log('✅ Click succeeded without coordinate errors');

      await delay(1000);

      // Step 6: Get menu structure
      console.log('📍 TEST 6: Getting menu structure...');
      const menuStructureResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: {
          action: 'get_menu',
          appId: freecadBundleId,
          maxDepth: 2,
        },
      });

      const menuContent = menuStructureResult?.result?.content?.[0]?.text ?? '';
      expect(menuContent).toContain('File');
      console.log('✅ Menu structure retrieved');

      // Step 7: Select File > Open menu item
      console.log('📍 TEST 7: Selecting File > Open menu...');
      const menuSelectResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: {
          action: 'select_menu',
          appId: freecadBundleId,
          menuPath: ['File', 'Open...'],
          windowId: windowId,
        },
      });

      expect(menuSelectResult?.result?.isError).not.toBe(true);
      const menuSelectContent = menuSelectResult?.result?.content?.[0]?.text ?? '';
      expect(menuSelectContent).toContain('Menu item selected');
      console.log('✅ File > Open menu selected successfully');

      await delay(2000);

      // Verify session path was created
      await sessionPathPromise;
      console.log('✅ Session artifacts created');

      console.log('\n📊 Test Summary:');
      console.log('  ✓ Open FreeCAD application');
      console.log('  ✓ View windows and get window ID');
      console.log('  ✓ Move window on-screen with set_window_bounds');
      console.log('  ✓ Verify window moved to valid coordinates');
      console.log('  ✓ Click window without coordinate errors');
      console.log('  ✓ Get menu structure');
      console.log('  ✓ Select File > Open menu item');
    } finally {
      // Cleanup: Close FreeCAD
      try {
        execFileSync('osascript', ['-e', `tell application "FreeCAD" to quit`], {
          timeout: 5000,
        });
      } catch (error) {
        console.warn('Failed to close FreeCAD:', error);
      }

      // Close the app
      await app?.close().catch(console.error);
    }
  });

  test('handles window resize correctly', async () => {
    ensurePlaywrightBrowsersInstalled();

    const freecadBundleId = resolveFreeCADBundleId();

    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    const readinessAgentId = 'software-engineer-agent';
    const testAgentId = `desktop-resize-e2e-${Date.now()}`;
    const testAgentName = `Desktop Resize E2E ${Date.now()}`;
    const sessionId = `resize-${Date.now()}`;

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
          systemPrompt: 'Specialist for testing window resizing.',
          toolIds: [
            'p1_desktop_app',
            'p1_desktop_window',
          ],
        }),
      });

      expect(createAgentResponse.ok).toBe(true);
      await waitForSessionPath(userDataRoot, testAgentId, sessionId, 60000);

      // Open FreeCAD
      console.log('📍 Opening FreeCAD...');
      await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_app',
        args: {
          action: 'open',
          appId: freecadBundleId,
          waitForLaunch: true,
        },
      });

      await delay(2000);

      // Get window info
      console.log('📍 Getting window info...');
      const viewResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: { action: 'view', appId: freecadBundleId },
      });

      const viewMeta = viewResult?.result?._meta as any;
      const windowId = viewMeta?.windows?.[0]?.windowId;
      expect(typeof windowId).toBe('number');

      // Resize window
      console.log('📍 Resizing window...');
      const newWidth = 800;
      const newHeight = 600;

      const resizeResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: {
          action: 'update_bounds',
          appId: freecadBundleId,
          windowId: windowId,
          width: newWidth,
          height: newHeight,
          ensureVisible: true,
        },
      });

      expect(resizeResult?.result?.isError).not.toBe(true);
      const resizeMeta = resizeResult?.result?._meta ?? {};
      const resizedBounds = resizeMeta.result?.bounds ?? resizeMeta.newBounds;
      expect(resizedBounds).toBeDefined();

      // Verify dimensions (allowing for ensureVisible constraints)
      expect(resizedBounds.width).toBeLessThanOrEqual(newWidth + 100);
      expect(resizedBounds.height).toBeLessThanOrEqual(newHeight + 100);
      console.log(`✅ Window resized to: ${resizedBounds.width}x${resizedBounds.height}`);

      // Verify by viewing again
      const verifyResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_desktop_window',
        args: { action: 'view', appId: freecadBundleId },
      });

      const verifyMeta = verifyResult?.result?._meta as any;
      const verifyBounds = verifyMeta?.windows?.[0]?.bounds;
      expect(verifyBounds).toBeDefined();
      console.log(`✅ Verified dimensions: ${verifyBounds.width}x${verifyBounds.height}`);
    } finally {
      // Cleanup
      try {
        execFileSync('osascript', ['-e', `tell application "FreeCAD" to quit`], {
          timeout: 5000,
        });
      } catch (error) {
        console.warn('Failed to close FreeCAD:', error);
      }

      await app?.close().catch(console.error);
    }
  });
});
