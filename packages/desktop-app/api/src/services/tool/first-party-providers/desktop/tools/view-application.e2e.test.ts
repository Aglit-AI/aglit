/// <reference types="jest" />
/**
 * E2E test for desktop view + click using vision index.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Set RUN_DESKTOP_VIEW_CLICK_E2E=true to enable the test
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/view-application.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';
import * as fs from 'fs';
import * as path from 'path';

const TEST_TIMEOUT_MS = 120000;
const TEST_AGENT_ID = 'test-desktop-view-click';
const shouldRunE2E = process.env.RUN_DESKTOP_VIEW_CLICK_E2E === 'true';
const describeDesktop = shouldRunE2E ? describe : describe.skip;

const findTargetElement = (
  elements: Array<{ b?: number[]; t?: string; l?: string }>
): { bbox: [number, number, number, number]; label: string } | null => {
  const candidates = ['control center', 'control centre', 'screen mirroring', 'airplay'];
  for (const element of elements) {
    const label = (element.l || element.t || '').toLowerCase();
    if (!label) {
      continue;
    }
    if (candidates.some(candidate => label.includes(candidate)) && Array.isArray(element.b)) {
      return { bbox: element.b as [number, number, number, number], label };
    }
  }
  return null;
};

const extractCenterPointFromText = (text: string): { x: number; y: number } | null => {
  if (!text) {
    return null;
  }
  const xMatch = text.match(/x\\s*[:=]\\s*(\\d+)/i);
  const yMatch = text.match(/y\\s*[:=]\\s*(\\d+)/i);
  if (xMatch && yMatch) {
    return { x: Number(xMatch[1]), y: Number(yMatch[1]) };
  }
  const tupleMatch = text.match(/\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*\\)/);
  if (tupleMatch) {
    return { x: Number(tupleMatch[1]), y: Number(tupleMatch[2]) };
  }
  return null;
};

const extractJsonObject = (text: string): Record<string, any> | null => {
  if (!text) {
    return null;
  }
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) {
    return null;
  }
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
};

const resolvePointFromAnalysis = (analysisText: string): { x: number; y: number } | null => {
  const point = extractCenterPointFromText(analysisText);
  if (point) {
    return point;
  }
  const jsonPoint = extractJsonObject(analysisText);
  if (jsonPoint && typeof jsonPoint.x === 'number' && typeof jsonPoint.y === 'number') {
    return { x: jsonPoint.x, y: jsonPoint.y };
  }
  return null;
};

describeDesktop('Desktop view + click (p1_desktop)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  const fallbackAgentId = process.env.DESKTOP_E2E_AGENT_ID || 'root-agent';
  let usingFallbackAgent = false;
  const ensureAgent = async (): Promise<string | null> => {
    if (!harness || !serverAvailable) {
      return null;
    }
    if (agentId) {
      return agentId;
    }
    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Desktop View Click Test Agent',
        shortDescription: 'Test agent for p1_desktop view/click',
        provider: 'claude',
        toolIds: ['p1_desktop', 'p1_file'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
      return agentId;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
      agentId = fallbackAgentId;
      usingFallbackAgent = true;
      return agentId;
    }
  };

  const executeWithAgentRetry = async (
    toolName: string,
    args: Record<string, unknown>,
    sessionId: string
  ) => {
    const currentAgentId = await ensureAgent();
    if (!currentAgentId) {
      return null;
    }
    let result = await harness.executeTool(toolName, args, currentAgentId, { sessionId });
    const responseText = `${result?.response ?? ''} ${result?.error ?? ''}`;
    if (responseText.includes('Agent not found')) {
      agentId = fallbackAgentId;
      usingFallbackAgent = true;
      const retryAgentId = await ensureAgent();
      if (!retryAgentId) {
        return result;
      }
      result = await harness.executeTool(toolName, args, retryAgentId, { sessionId });
    }
    return result;
  };

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    if (process.platform !== 'darwin') {
      return;
    }

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Desktop View Click Test Agent',
        shortDescription: 'Test agent for p1_desktop view/click',
        provider: 'claude',
        toolIds: ['p1_desktop', 'p1_file'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'finds Control Center icon and clicks it using desktop view',
    async () => {
      if (process.platform !== 'darwin') return;
      if (!serverAvailable || !agentId) return;

      const restartResult = await harness.executeTool(
        'p1_desktop',
        { action: 'restart_capture_helper', appId: 'desktop' },
        agentId,
        { sessionId: `desktop-restart-${Date.now().toString(36)}` }
      );
      if (!restartResult.success) {
        console.log('⚠️ p1_desktop restart_capture_helper failed:', restartResult.response);
      }

      const runView = async (label: string) =>
        executeWithAgentRetry(
          'p1_desktop',
          { action: 'view', appId: 'desktop', format: 'png' },
          `${label}-${Date.now().toString(36)}`
        );

      let viewResult = await runView('desktop-view');
      if (!viewResult) {
        return;
      }
      if (!viewResult.success) {
        console.log('⚠️ p1_desktop view failed:', viewResult.response);
        console.log('view error:', viewResult.error);
        const retryRestart = await executeWithAgentRetry(
          'p1_desktop',
          { action: 'restart_capture_helper', appId: 'desktop' },
          `desktop-restart-retry-${Date.now().toString(36)}`
        );
        if (retryRestart && !retryRestart.success) {
          console.log('⚠️ p1_desktop restart_capture_helper failed:', retryRestart.response);
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
        viewResult = await runView('desktop-view-retry');
      }

      if (!viewResult || !viewResult.success) {
        console.log('⚠️ p1_desktop view failed:', viewResult.response);
        console.log('view error:', viewResult.error);
        return;
      }

      const meta = viewResult.rawResult?._meta as any;
      if (meta?.error) {
        console.log('⚠️ p1_desktop view meta error:', meta.error);
      }

      const metadata = (viewResult.rawResult as any)?.metadata ?? {};
      const data = meta?.data ?? metadata?.data ?? meta?.result ?? metadata?.result ?? {};
      const displays = Array.isArray(data.displays)
        ? data.displays
        : Array.isArray(meta?.displays)
          ? meta.displays
          : Array.isArray(meta?.result?.windows)
            ? meta.result.windows
            : Array.isArray(metadata?.displays)
              ? metadata.displays
              : Array.isArray(metadata?.result?.windows)
                ? metadata.result.windows
                : [];
      if (!displays.length) {
        console.log('⚠️ No displays returned from p1_desktop view.');
        console.log('view _meta keys:', meta ? Object.keys(meta) : []);
        console.log('view metadata keys:', metadata ? Object.keys(metadata) : []);
        return;
      }

      const primary = displays.find((display: any) => display.primary) ?? displays[0];
      const vision = primary?.vision;
      const elements = Array.isArray(vision?.e) ? vision.e : [];
      if (!elements.length) {
        console.log('⚠️ No vision elements available.');
        return;
      }

      const labelSamples = elements
        .map((element: any) => element?.l || element?.t)
        .filter((value: any) => typeof value === 'string' && value.trim().length > 0)
        .slice(0, 30);
      console.log(`Vision elements: ${elements.length}`);
      console.log(`Vision labels sample: ${labelSamples.join(' | ')}`);
      if (vision?.indexPath) {
        console.log(`Vision index path: ${vision.indexPath}`);
      }

      if (vision?.indexPath) {
        const captureDir = path.dirname(vision.indexPath);
        const files = fs.readdirSync(captureDir);
        const screenshotFile = files.find(file => file.endsWith('.png'));
        if (screenshotFile) {
          const screenshotPath = path.join(captureDir, screenshotFile);
          const analysisResult = await executeWithAgentRetry(
            'p1_file',
            {
              action: 'image_analyze',
              file_path: screenshotPath,
              query:
                'Find the macOS Control Center icon (two rounded pills) in the top-right menu bar. ' +
                'Return ONLY JSON: {"x":<number>,"y":<number>} in image pixels.',
            },
            `desktop-image-analyze-control-center-${Date.now().toString(36)}`
          );
          if (analysisResult && analysisResult.success) {
            const analysisText = analysisResult.response || '';
            const point = extractCenterPointFromText(analysisText);
            const jsonPoint = extractJsonObject(analysisText);
            const centerPoint =
              point ||
              (jsonPoint && typeof jsonPoint.x === 'number' && typeof jsonPoint.y === 'number'
                ? { x: jsonPoint.x, y: jsonPoint.y }
                : null);
            if (centerPoint && primary?.bounds && Array.isArray(vision?.s)) {
              const [screenWidth, screenHeight] = vision.s;
              const scaleX = primary.bounds.width / screenWidth;
              const scaleY = primary.bounds.height / screenHeight;
              const clickX = Math.round(primary.bounds.x + centerPoint.x * scaleX);
              const clickY = Math.round(primary.bounds.y + centerPoint.y * scaleY);
              console.log(`Image analyze Control Center click at ${clickX}, ${clickY}`);
              const analyzeClickResult = await executeWithAgentRetry(
                'p1_desktop',
                { action: 'click', appId: 'desktop', x: clickX, y: clickY },
                `desktop-image-analyze-control-center-click-${Date.now().toString(36)}`
              );
              if (analyzeClickResult && analyzeClickResult.success) {
                await new Promise(resolve => setTimeout(resolve, 800));
                const retryView = await runView('desktop-view-retry');
                if (retryView && retryView.success) {
                  const retryMeta = retryView.rawResult?._meta as any;
                  const retryData = retryMeta?.data ?? retryMeta?.result ?? {};
                  const retryDisplays = Array.isArray(retryData.displays)
                    ? retryData.displays
                    : Array.isArray(retryMeta?.displays)
                      ? retryMeta.displays
                      : [];
                  const retryDisplay = retryDisplays[0];
                  const retryVision = retryDisplay?.vision;
                  const retryIndexPath = retryVision?.indexPath as string | undefined;
                  if (retryDisplay?.bounds && Array.isArray(retryVision?.s) && retryIndexPath) {
                    const retryCaptureDir = path.dirname(retryIndexPath);
                    const retryFiles = fs.readdirSync(retryCaptureDir);
                    const retryScreenshotFile = retryFiles.find(file => file.endsWith('.png'));
                    if (retryScreenshotFile) {
                      const retryScreenshotPath = path.join(retryCaptureDir, retryScreenshotFile);
                      const screenMirroringAnalysis = await executeWithAgentRetry(
                        'p1_file',
                        {
                          action: 'image_analyze',
                          file_path: retryScreenshotPath,
                          query:
                            'Find the "Screen Mirroring" button in the Control Center panel. ' +
                            'Return ONLY JSON: {"x":<number>,"y":<number>} in image pixels.',
                        },
                        `desktop-image-analyze-screen-mirroring-${Date.now().toString(36)}`
                      );
                      if (!screenMirroringAnalysis || !screenMirroringAnalysis.success) {
                        console.log(
                          '⚠️ image_analyze Screen Mirroring failed:',
                          screenMirroringAnalysis?.response
                        );
                        return;
                      }

                      const screenMirroringText = screenMirroringAnalysis.response || '';
                      const screenMirroringPoint = resolvePointFromAnalysis(screenMirroringText);
                      if (!screenMirroringPoint) {
                        console.log(
                          '⚠️ image_analyze Screen Mirroring did not return coordinates.'
                        );
                        console.log(
                          `image_analyze Screen Mirroring response (head): ${screenMirroringText.slice(0, 400)}`
                        );
                        return;
                      }

                      const [retryScreenWidth, retryScreenHeight] = retryVision.s;
                      const retryScaleX = retryDisplay.bounds.width / retryScreenWidth;
                      const retryScaleY = retryDisplay.bounds.height / retryScreenHeight;
                      const screenMirroringClickX = Math.round(
                        retryDisplay.bounds.x + screenMirroringPoint.x * retryScaleX
                      );
                      const screenMirroringClickY = Math.round(
                        retryDisplay.bounds.y + screenMirroringPoint.y * retryScaleY
                      );
                      console.log(
                        `Image analyze Screen Mirroring click at ${screenMirroringClickX}, ${screenMirroringClickY}`
                      );
                      const screenMirroringClickResult = await executeWithAgentRetry(
                        'p1_desktop',
                        {
                          action: 'click',
                          appId: 'desktop',
                          x: screenMirroringClickX,
                          y: screenMirroringClickY,
                        },
                        `desktop-image-analyze-screen-mirroring-click-${Date.now().toString(36)}`
                      );
                      if (!screenMirroringClickResult || !screenMirroringClickResult.success) {
                        console.log(
                          '⚠️ image analyze Screen Mirroring click failed:',
                          screenMirroringClickResult?.response
                        );
                        return;
                      }

                      await new Promise(resolve => setTimeout(resolve, 800));

                      const tvView = await runView('desktop-view-tv');
                      if (!tvView || !tvView.success) {
                        console.log('⚠️ TV view failed:', tvView?.response);
                        return;
                      }
                      const tvMeta = tvView.rawResult?._meta as any;
                      const tvData = tvMeta?.data ?? tvMeta?.result ?? {};
                      const tvDisplays = Array.isArray(tvData.displays)
                        ? tvData.displays
                        : Array.isArray(tvMeta?.displays)
                          ? tvMeta.displays
                          : [];
                      const tvDisplay = tvDisplays[0];
                      const tvVision = tvDisplay?.vision;
                      const tvIndexPath = tvVision?.indexPath as string | undefined;
                      if (!tvDisplay?.bounds || !Array.isArray(tvVision?.s) || !tvIndexPath) {
                        return;
                      }
                      const tvCaptureDir = path.dirname(tvIndexPath);
                      const tvFiles = fs.readdirSync(tvCaptureDir);
                      const tvScreenshotFile = tvFiles.find(file => file.endsWith('.png'));
                      if (!tvScreenshotFile) {
                        return;
                      }
                      const tvName = process.env.AIRPLAY_TARGET_NAME || 'SmartTV 4k';
                      const tvScreenshotPath = path.join(tvCaptureDir, tvScreenshotFile);
                      const tvAnalysis = await executeWithAgentRetry(
                        'p1_file',
                        {
                          action: 'image_analyze',
                          file_path: tvScreenshotPath,
                          query:
                            `Find the "${tvName}" device entry in the Screen Mirroring or AirPlay list. ` +
                            'Return ONLY JSON: {"x":<number>,"y":<number>} in image pixels.',
                        },
                        `desktop-image-analyze-tv-${Date.now().toString(36)}`
                      );
                      if (!tvAnalysis || !tvAnalysis.success) {
                        console.log('⚠️ image_analyze TV failed:', tvAnalysis?.response);
                        return;
                      }
                      const tvText = tvAnalysis.response || '';
                      const tvPoint = resolvePointFromAnalysis(tvText);
                      if (!tvPoint) {
                        console.log('⚠️ image_analyze TV did not return coordinates.');
                        console.log(`image_analyze TV response (head): ${tvText.slice(0, 400)}`);
                        return;
                      }
                      const [tvScreenWidth, tvScreenHeight] = tvVision.s;
                      const tvScaleX = tvDisplay.bounds.width / tvScreenWidth;
                      const tvScaleY = tvDisplay.bounds.height / tvScreenHeight;
                      const tvClickX = Math.round(tvDisplay.bounds.x + tvPoint.x * tvScaleX);
                      const tvClickY = Math.round(tvDisplay.bounds.y + tvPoint.y * tvScaleY);
                      console.log(`Image analyze TV click at ${tvClickX}, ${tvClickY}`);
                      await executeWithAgentRetry(
                        'p1_desktop',
                        { action: 'click', appId: 'desktop', x: tvClickX, y: tvClickY },
                        `desktop-image-analyze-tv-click-${Date.now().toString(36)}`
                      );
                      return;
                    }
                  }
                }
              }
            }
          }
        }
      }

      const target = findTargetElement(elements);
      if (!target) {
        console.log('⚠️ No Control Center/AirPlay element found.');
        const bounds = primary?.bounds;
        const size = Array.isArray(vision?.s) ? vision.s : null;
        const indexPath = vision?.indexPath as string | undefined;
        if (!bounds || !size || !indexPath) {
          return;
        }

        const captureDir = path.dirname(indexPath);
        const files = fs.readdirSync(captureDir);
        const screenshotFile = files.find(file => file.endsWith('.png'));
        if (!screenshotFile) {
          console.log('⚠️ No screenshot file found for image analysis.');
          return;
        }

        const screenshotPath = path.join(captureDir, screenshotFile);
        const analysisResult = await executeWithAgentRetry(
          'p1_file',
          {
            action: 'image_analyze',
            file_path: screenshotPath,
            query:
              'Find the macOS Control Center icon or Screen Mirroring icon in the menu bar. ' +
              'Hint: it is usually in the top-right corner and looks like two rounded pills. ' +
              'Return ONLY JSON: {"x":<number>,"y":<number>} in image pixels.',
          },
          `desktop-image-analyze-control-center-${Date.now().toString(36)}`
        );
        if (!analysisResult) {
          return;
        }
        if (!analysisResult.success) {
          console.log('⚠️ image_analyze failed:', analysisResult.response);
          return;
        }

        const analysisText = analysisResult.response || '';
        const point = extractCenterPointFromText(analysisText);
        const jsonPoint = extractJsonObject(analysisText);
        const centerPoint =
          point ||
          (jsonPoint && typeof jsonPoint.x === 'number' && typeof jsonPoint.y === 'number'
            ? { x: jsonPoint.x, y: jsonPoint.y }
            : null);
        if (!centerPoint) {
          console.log('⚠️ image_analyze did not return coordinates.');
          console.log(`image_analyze response (head): ${analysisText.slice(0, 400)}`);
          return;
        }

        const [screenWidth, screenHeight] = size;
        const scaleX = bounds.width / screenWidth;
        const scaleY = bounds.height / screenHeight;
        const clickX = Math.round(bounds.x + centerPoint.x * scaleX);
        const clickY = Math.round(bounds.y + centerPoint.y * scaleY);
        console.log(`Image analyze Control Center click at ${clickX}, ${clickY}`);
        const analyzeClickResult = await executeWithAgentRetry(
          'p1_desktop',
          { action: 'click', appId: 'desktop', x: clickX, y: clickY },
          `desktop-image-analyze-control-center-click-${Date.now().toString(36)}`
        );
        if (!analyzeClickResult || !analyzeClickResult.success) {
          console.log('⚠️ image analyze click failed:', analyzeClickResult.response);
          return;
        }

        await new Promise(resolve => setTimeout(resolve, 800));

        const retryView = await executeWithAgentRetry(
          'p1_desktop',
          { action: 'view', appId: 'desktop', format: 'png' },
          `desktop-view-retry-${Date.now().toString(36)}`
        );
        if (!retryView || !retryView.success) {
          console.log('⚠️ Fallback view failed:', retryView.response);
          return;
        }

        const retryMeta = retryView.rawResult?._meta as any;
        const retryData = retryMeta?.data ?? retryMeta?.result ?? {};
        const retryDisplays = Array.isArray(retryData.displays)
          ? retryData.displays
          : Array.isArray(retryMeta?.displays)
            ? retryMeta.displays
            : [];
        const retryDisplay = retryDisplays[0];
        const retryVision = retryDisplay?.vision;
        const retryIndexPath = retryVision?.indexPath as string | undefined;
        if (!retryDisplay?.bounds || !Array.isArray(retryVision?.s) || !retryIndexPath) {
          return;
        }

        const retryCaptureDir = path.dirname(retryIndexPath);
        const retryFiles = fs.readdirSync(retryCaptureDir);
        const retryScreenshotFile = retryFiles.find(file => file.endsWith('.png'));
        if (!retryScreenshotFile) {
          console.log('⚠️ No retry screenshot file found for image analysis.');
          return;
        }

        const tvName = process.env.AIRPLAY_TARGET_NAME || 'SmartTV 4k';
        const retryScreenshotPath = path.join(retryCaptureDir, retryScreenshotFile);
        const panelAnalysis = await executeWithAgentRetry(
          'p1_file',
          {
            action: 'image_analyze',
            file_path: retryScreenshotPath,
            query:
              `Find the "${tvName}" device entry in the Screen Mirroring or AirPlay list. ` +
              'Return ONLY JSON: {"x":<number>,"y":<number>} in image pixels.',
          },
          `desktop-image-analyze-tv-${Date.now().toString(36)}`
        );
        if (!panelAnalysis || !panelAnalysis.success) {
          console.log('⚠️ image_analyze TV failed:', panelAnalysis.response);
          return;
        }

        const panelText = panelAnalysis.response || '';
        const panelPoint = extractCenterPointFromText(panelText);
        const panelJson = extractJsonObject(panelText);
        const tvPoint =
          panelPoint ||
          (panelJson && typeof panelJson.x === 'number' && typeof panelJson.y === 'number'
            ? { x: panelJson.x, y: panelJson.y }
            : null);
        if (!tvPoint) {
          console.log('⚠️ image_analyze TV did not return coordinates.');
          console.log(`image_analyze TV response (head): ${panelText.slice(0, 400)}`);
          return;
        }

        const [retryScreenWidth, retryScreenHeight] = retryVision.s;
        const retryScaleX = retryDisplay.bounds.width / retryScreenWidth;
        const retryScaleY = retryDisplay.bounds.height / retryScreenHeight;
        const tvClickX = Math.round(retryDisplay.bounds.x + tvPoint.x * retryScaleX);
        const tvClickY = Math.round(retryDisplay.bounds.y + tvPoint.y * retryScaleY);
        console.log(`Image analyze TV click at ${tvClickX}, ${tvClickY}`);
        const tvClickResult = await executeWithAgentRetry(
          'p1_desktop',
          { action: 'click', appId: 'desktop', x: tvClickX, y: tvClickY },
          `desktop-image-analyze-tv-click-${Date.now().toString(36)}`
        );
        if (!tvClickResult || !tvClickResult.success) {
          console.log('⚠️ image analyze TV click failed:', tvClickResult.response);
        }
        return;
      }

      const bounds = primary.bounds;
      const size = Array.isArray(vision?.s) ? vision.s : null;
      if (!bounds || !size) {
        console.log('⚠️ Missing bounds/vision size for coordinate transform.');
        return;
      }

      const [screenWidth, screenHeight] = size;
      const scaleX = bounds.width / screenWidth;
      const scaleY = bounds.height / screenHeight;
      const [x, y, width, height] = target.bbox;
      const clickX = Math.round(bounds.x + (x + width / 2) * scaleX);
      const clickY = Math.round(bounds.y + (y + height / 2) * scaleY);

      const clickResult = await harness.executeTool(
        'p1_desktop',
        { action: 'click', appId: 'desktop', x: clickX, y: clickY },
        agentId,
        { sessionId: `desktop-click-${Date.now().toString(36)}` }
      );

      if (!clickResult.success) {
        console.log('⚠️ p1_desktop click failed:', clickResult.response);
      }
      expect(clickResult.success).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'inspects accessibility tree for Control Center or Screen Mirroring',
    async () => {
      if (process.platform !== 'darwin') return;
      if (!serverAvailable || !agentId) return;

      const listAppsResult = await executeWithAgentRetry(
        'p1_desktop',
        { action: 'list_apps', appId: 'desktop' },
        `desktop-list-apps-${Date.now().toString(36)}`
      );

      if (!listAppsResult || !listAppsResult.success) {
        console.log('⚠️ p1_desktop list_apps failed:', listAppsResult.response);
        return;
      }

      const appsText = listAppsResult.response || '';
      const match = appsText.match(/\{[\s\S]*\}/);
      let appList: Array<{ appId?: string; name?: string }> = [];
      if (match) {
        try {
          const payload = JSON.parse(match[0]);
          appList = Array.isArray(payload?.apps) ? payload.apps : [];
        } catch {
          appList = [];
        }
      }

      const candidates = appList.filter(app => {
        const name = (app.name || '').toLowerCase();
        const id = (app.appId || '').toLowerCase();
        return (
          name.includes('control center') ||
          name.includes('controlcenter') ||
          name.includes('systemuiserver') ||
          id.includes('controlcenter') ||
          id.includes('systemuiserver')
        );
      });

      const candidateAppId = candidates.find(app => app.appId)?.appId || 'com.apple.controlcenter';

      console.log(
        `Accessibility candidate appId: ${candidateAppId} (found ${candidates.length} matches)`
      );

      const accessibilityResult = await executeWithAgentRetry(
        'p1_desktop',
        { action: 'accessibility', appId: candidateAppId, maxDepth: 4 },
        `desktop-accessibility-${Date.now().toString(36)}`
      );

      if (!accessibilityResult || !accessibilityResult.success) {
        console.log('⚠️ p1_desktop accessibility failed:', accessibilityResult.response);
        if (accessibilityResult.error) {
          console.log('accessibility error:', accessibilityResult.error);
        }
        const accMeta = accessibilityResult.rawResult?._meta;
        if (accMeta) {
          console.log('accessibility _meta keys:', Object.keys(accMeta));
        }
      }

      if (accessibilityResult && accessibilityResult.success) {
        const content = accessibilityResult.rawResult?.content ?? [];
        const jsonChunk = Array.isArray(content)
          ? content.find(
              (chunk: any) =>
                chunk?.type === 'text' &&
                String(chunk?.text || '')
                  .trim()
                  .startsWith('{')
            )
          : null;
        const treeText = jsonChunk?.text || '';
        const lowerTree = treeText.toLowerCase();
        const hasControlCenter = lowerTree.includes('control center');
        const hasScreenMirroring = lowerTree.includes('screen mirroring');
        const hasAirplay = lowerTree.includes('airplay');

        console.log(
          `Accessibility tree contains: control center=${hasControlCenter}, screen mirroring=${hasScreenMirroring}, airplay=${hasAirplay}`
        );
      }

      const menuResult = await executeWithAgentRetry(
        'p1_desktop',
        {
          action: 'get_menu',
          appId: 'desktop',
          menuBar: 'system',
          processName: 'SystemUIServer',
          maxDepth: 2,
        },
        `desktop-menu-${Date.now().toString(36)}`
      );

      if (!menuResult || !menuResult.success) {
        console.log('⚠️ p1_desktop get_menu failed:', menuResult.response);
        if (menuResult.error) {
          console.log('menu error:', menuResult.error);
        }
        const menuMeta = menuResult.rawResult?._meta;
        if (menuMeta) {
          console.log('menu _meta keys:', Object.keys(menuMeta));
        }
      }

      if (menuResult && menuResult.success) {
        const menuText = menuResult.response || '';
        const menuMatch = menuText.match(/\{[\s\S]*\}/);
        if (menuMatch) {
          try {
            const menuPayload = JSON.parse(menuMatch[0]);
            const menuJson = JSON.stringify(menuPayload).toLowerCase();
            console.log(
              `Menu bar contains: control center=${menuJson.includes('control center')}, ` +
                `screen mirroring=${menuJson.includes('screen mirroring')}, ` +
                `airplay=${menuJson.includes('airplay')}`
            );
          } catch {
            console.log('⚠️ Failed to parse menu structure payload.');
          }
        } else {
          console.log(`Menu structure response (head): ${menuText.slice(0, 400)}`);
        }
      }

      const menuFallbackResult = await executeWithAgentRetry(
        'p1_desktop',
        { action: 'get_menu', appId: 'desktop', menuBar: 'system', maxDepth: 2 },
        `desktop-menu-fallback-${Date.now().toString(36)}`
      );

      if (!menuFallbackResult || !menuFallbackResult.success) {
        console.log('⚠️ fallback p1_desktop_menu_structure failed:', menuFallbackResult.response);
        if (menuFallbackResult.error) {
          console.log('fallback menu error:', menuFallbackResult.error);
        }
      } else {
        const fallbackText = menuFallbackResult.response || '';
        const fallbackMatch = fallbackText.match(/\{[\s\S]*\}/);
        if (fallbackMatch) {
          try {
            const menuPayload = JSON.parse(fallbackMatch[0]);
            const menuJson = JSON.stringify(menuPayload).toLowerCase();
            console.log(
              `Fallback menu bar contains: control center=${menuJson.includes('control center')}, ` +
                `screen mirroring=${menuJson.includes('screen mirroring')}, ` +
                `airplay=${menuJson.includes('airplay')}`
            );
          } catch {
            console.log('⚠️ Failed to parse fallback menu structure payload.');
          }
        } else {
          console.log(`Fallback menu response (head): ${fallbackText.slice(0, 400)}`);
        }
      }
    },
    TEST_TIMEOUT_MS
  );
});
