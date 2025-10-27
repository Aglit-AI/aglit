import fs from 'fs';
import os from 'os';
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
  waitForCondition,
  waitForHealth,
  waitForSessionPath,
} from './utils/desktop-app';

const FREECAD_APP_NAME = 'FreeCAD';

const createCubeStl = (): string => {
  // Simple 1x1x1 cube represented with 12 triangles in ASCII STL format
  return `solid aglitCube
facet normal 0 0 1
  outer loop
    vertex 0 0 1
    vertex 1 0 1
    vertex 0 1 1
  endloop
endfacet
facet normal 0 0 1
  outer loop
    vertex 1 0 1
    vertex 1 1 1
    vertex 0 1 1
  endloop
endfacet
facet normal 0 0 -1
  outer loop
    vertex 0 0 0
    vertex 0 1 0
    vertex 1 0 0
  endloop
endfacet
facet normal 0 0 -1
  outer loop
    vertex 1 0 0
    vertex 0 1 0
    vertex 1 1 0
  endloop
endfacet
facet normal 0 1 0
  outer loop
    vertex 0 1 0
    vertex 0 1 1
    vertex 1 1 0
  endloop
endfacet
facet normal 0 1 0
  outer loop
    vertex 1 1 0
    vertex 0 1 1
    vertex 1 1 1
  endloop
endfacet
facet normal 0 -1 0
  outer loop
    vertex 0 0 0
    vertex 1 0 0
    vertex 0 0 1
  endloop
endfacet
facet normal 0 -1 0
  outer loop
    vertex 1 0 0
    vertex 1 0 1
    vertex 0 0 1
  endloop
endfacet
facet normal 1 0 0
  outer loop
    vertex 1 0 0
    vertex 1 1 0
    vertex 1 0 1
  endloop
endfacet
facet normal 1 0 0
  outer loop
    vertex 1 1 0
    vertex 1 1 1
    vertex 1 0 1
  endloop
endfacet
facet normal -1 0 0
  outer loop
    vertex 0 0 0
    vertex 0 0 1
    vertex 0 1 0
  endloop
endfacet
facet normal -1 0 0
  outer loop
    vertex 0 1 0
    vertex 0 0 1
    vertex 0 1 1
  endloop
endfacet
endsolid aglitCube
`;
};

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

const ensureDownloadsDirectory = (): string => {
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  fs.mkdirSync(downloadsDir, { recursive: true });
  return downloadsDir;
};

const writeCadFixture = (): string => {
  const downloadsDir = ensureDownloadsDirectory();
  const filePath = path.join(downloadsDir, `aglit-desktop-e2e-${Date.now()}.stl`);
  fs.writeFileSync(filePath, createCubeStl(), 'utf8');
  return filePath;
};

const cleanUpCadFixture = (filePath: string) => {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (error) {
    console.warn('[desktop-cad-test] Failed to remove CAD fixture:', error);
  }
};

test.describe('Desktop CAD workflow', () => {
  test.skip(process.platform !== 'darwin', 'Desktop CAD e2e is only supported on macOS.');
  test.setTimeout(240_000);

  test('opens a CAD file in FreeCAD and records a desktop stream', async () => {
    ensurePlaywrightBrowsersInstalled();

    const freecadBundleId = resolveFreeCADBundleId();
    const cadFilePath = writeCadFixture();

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
          systemPrompt: 'Agent used for CAD end-to-end verification.',
          toolIds: [
            '1p_freecad_open_file',
            '1p_desktop_open_application',
            '1p_desktop_view_application',
            '1p_desktop_click',
            '1p_desktop_type',
            '1p_desktop_get_displays',
            '1p_desktop_list_applications',
          ],
        }),
      });

      expect(createAgentResponse.ok).toBe(true);

      const openResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: '1p_freecad_open_file',
        args: {
          file_path: cadFilePath,
          list_objects: true,
        },
      });

      const toolContent = openResult?.result?.content?.[0]?.text ?? '';
      expect(toolContent).toContain('CAD File Opened Successfully');

      await delay(5000);

      const viewResult = await callTool({
        baseUrl,
        agentId: testAgentId,
        sessionId,
        toolName: '1p_desktop_view_application',
        args: {
          bundleId: freecadBundleId,
        },
      });

      await delay(5000);

      const viewMeta = (viewResult?.result?._meta || {}) as Record<string, any>;
      const resolvedBundleId =
        viewMeta.desktopAppleBundleId ??
        viewMeta?.data?.desktopAppleBundleId ??
        viewMeta?.data?.appBundleId ??
        null;
      expect(typeof resolvedBundleId === 'string' && resolvedBundleId.length > 0).toBe(true);
      expect((resolvedBundleId as string).toLowerCase()).toContain('freecad');

      const cancelResponse = await fetch(
        `${baseUrl}/provider-invocations/sessions/${sessionId}/cancel?agentId=${encodeURIComponent(testAgentId)}`,
        { method: 'POST' },
      );
      expect(cancelResponse.ok, `Cancel session responded with ${cancelResponse.status}`).toBe(true);

      const sessionPath = await waitForSessionPath(userDataRoot, testAgentId, sessionId, 90000);
      console.log(`[desktop-cad-test] Session artifacts located at: ${sessionPath}`);

      const screenshotsDir = path.join(sessionPath, 'apps', 'screenshots');
      await waitForCondition(() => {
        try {
          if (!fs.existsSync(screenshotsDir)) {
            return false;
          }
          const files = fs.readdirSync(screenshotsDir);
          return files.some(entry => /\.(png|jpg)$/i.test(entry));
        } catch (error) {
          return false;
        }
      }, 120000, 500);
      const screenshotFiles = fs.readdirSync(screenshotsDir).filter(entry => /\.(png|jpg)$/i.test(entry));
      expect(screenshotFiles.length).toBeGreaterThan(0);

      const recordingDir = path.join(sessionPath, 'desktop', 'recordings');
      if (fs.existsSync(recordingDir)) {
        const recordingFiles = fs.readdirSync(recordingDir).filter(entry =>
          /\.(mov|mp4|webm|m4v|mpeg)$/i.test(entry),
        );
        expect(recordingFiles.length).toBeGreaterThan(0);
      }
    } finally {
      try {
        execFileSync('osascript', ['-e', `tell application id "org.freecad.FreeCAD" to quit`], {
          stdio: 'ignore',
        });
      } catch (error) {
        try {
          execFileSync('osascript', ['-e', `tell application "${FREECAD_APP_NAME}" to quit`], {
            stdio: 'ignore',
          });
        } catch (fallbackError) {
          console.warn('⚠️ [desktop-cad-test] Failed to quit FreeCAD:', fallbackError);
        }
      }

      cleanUpCadFixture(cadFilePath);

      try {
        await fetch(`${baseUrl}/agents/${testAgentId}`, { method: 'DELETE' });
      } catch (error) {
        console.warn('[desktop-cad-test] Failed to delete test agent:', error);
      }

      await app.close();
      fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
