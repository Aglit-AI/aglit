import fs from 'fs';
import path from 'path';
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
} from './utils/desktop-app';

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
    console.warn('[desktop-cad-test] Failed to query FreeCAD bundle ID via osascript:', error);
  }

  if (fs.existsSync('/Applications/FreeCAD.app')) {
    return 'org.freecadweb.FreeCAD';
  }

  throw new Error(
    'FreeCAD must be installed in /Applications for this test. Download from https://www.freecad.org/downloads.php.'
  );
};

const buildPythonMacro = (): string => [
  'import FreeCAD',
  'import FreeCADGui',
  'import Part',
  "doc = FreeCAD.newDocument('AglitE2E')",
  "body = FreeCAD.ActiveDocument.addObject('Part::Feature','E2ECircle')",
  'body.Shape = Part.makeCylinder(12, 4, FreeCAD.Vector(0,0,0), FreeCAD.Vector(0,0,1))',
  'FreeCAD.ActiveDocument.recompute()',
  'FreeCADGui.ActiveDocument.ActiveView.viewAxonometric()',
  'FreeCADGui.ActiveDocument.ActiveView.fitAll()',
  "print('E2E ready')",
].join('\r');

test.describe('Desktop CAD workflow (generic tools)', () => {
  test.skip(process.platform !== 'darwin', 'Desktop CAD e2e is only supported on macOS.');
  test.setTimeout(240_000);

  test('creates a FreeCAD shape using desktop automation tools', async () => {
    ensurePlaywrightBrowsersInstalled();

    const freecadBundleId = resolveFreeCADBundleId();

    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    const readinessAgentId = 'software-engineer-agent';
    const testAgentId = `desktop-cad-e2e-${Date.now()}`;
    const testAgentName = `Desktop CAD E2E ${Date.now()}`;
    const sessionId = `desktop-cad-${Date.now()}`;

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, readinessAgentId);

      const createAgentResponse = await fetch(`${baseUrl}/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: testAgentId,
          name: testAgentName,
          systemPrompt:
            'Specialist for validating FreeCAD workflows via generic desktop automation tools.',
          toolIds: [
            'p1_app_open',
            'p1_app_visual_analysis',
            'p1_app_select_menu',
            'p1_app_click',
            'p1_app_type',
            'p1_app_accessibility_tree',
            'p1_desktop_list_applications',
            'p1_desktop_get_displays',
            'p1_desktop_get_cursor_position',
            'p1_terminal_open_terminal',
            'p1_terminal_terminal_type',
            'p1_terminal_file_write',
            'p1_terminal_file_update',
            'p1_terminal_view_terminal',
            'p1_terminal_close_terminal',
          ],
        }),
      });

      expect(createAgentResponse.ok).toBe(true);

      // Ensure session directories are available once tools run
      const sessionPathPromise = waitForSessionPath(userDataRoot, testAgentId, sessionId, 60000);

      // Open FreeCAD using the desktop automation tool
      const openResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_app_open',
        args: {
          bundleId: freecadBundleId,
          appName: FREECAD_APP_NAME,
          waitForLaunch: true,
          activateApp: true,
        },
      });

      const openMeta = openResult?.result?._meta ?? {};
      expect(openMeta.success).toBe(true);
      expect(openMeta.bundleId || openMeta.desktopAppleBundleId).toBeTruthy();

      // Capture window info and retrieve windowId for targeted typing
      const initialView = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_app_visual_analysis',
        args: { bundleId: freecadBundleId, format: 'png' },
      });

      const viewMeta = initialView?.result?._meta as any;
      const windows = Array.isArray(viewMeta?.windows) ? viewMeta.windows : [];
      expect(windows.length).toBeGreaterThan(0);
      const primaryWindow = windows[0];
      const windowId = primaryWindow?.windowId;
      expect(typeof windowId).toBe('number');

      // Open the Python console via menu selection (View > Panels > Python console)
      const menuResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_app_select_menu',
        args: {
          bundleId: freecadBundleId,
          menuPath: ['View', 'Panels', 'Python console'],
          focusWindowId: windowId,
          timeoutMs: 15000,
        },
      });
      expect(menuResult?.result?._meta?.success ?? true).toBe(true);

      // Type the Python macro directly into the Python console
      await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_app_type',
        args: {
          bundleId: freecadBundleId,
          windowId,
          text: `${buildPythonMacro()}\r`,
          delay: 25,
          dismissAutocomplete: true,
        },
      });

      await delay(4000);

      // Inspect the accessibility tree to confirm the new box exists
      const accessibilityResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_app_accessibility_tree',
        args: {
          bundleId: freecadBundleId,
          windowId,
          maxDepth: 4,
        },
      });

      const treeContent = accessibilityResult?.result?.content?.[0]?.text ?? '';
      expect(treeContent).toContain('E2ECircle');

      // Capture the updated viewport for verification
      const finalView = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: 'p1_app_visual_analysis',
        args: { bundleId: freecadBundleId, format: 'png' },
      });

      const finalMeta = finalView?.result?._meta as any;
      const finalWindows = Array.isArray(finalMeta?.windows) ? finalMeta.windows : [];
      expect(finalWindows.length).toBeGreaterThan(0);
      const latestScreenshot = finalWindows[0]?.screenshot?.outputPath;
      expect(typeof latestScreenshot).toBe('string');

      const sessionPath = await sessionPathPromise;
      if (latestScreenshot) {
        const screenshotExists = fs.existsSync(latestScreenshot);
        const relativeScreenshot = path.relative(sessionPath, latestScreenshot);
        expect(screenshotExists).toBe(true);
        console.log(`[desktop-cad-test] Screenshot captured: ${relativeScreenshot}`);
      }
    } finally {
      await app.close();
    }
  });
});
