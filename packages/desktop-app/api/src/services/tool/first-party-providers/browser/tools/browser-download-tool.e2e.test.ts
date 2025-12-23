/**
 * Integration test for p1_browser_action download_file + check_download_progress.
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *   - Browser automation allowed for the chosen browser (e.g. macOS "Allow JavaScript from Apple Events")
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/browser-download-tool.e2e.test.ts --runInBand
 */

import * as fs from 'fs';
import { TestHarness } from '../../../../../testing/tool-test-harness';

let harness: TestHarness;
let serverAvailable = false;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe('Browser download file E2E', () => {
  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
  }, 60000);

  it(
    'downloads a file and reports completion',
    async () => {
      if (!serverAvailable) {
        throw new Error(`Server not available. Start with "pnpm run dev" to run this test.`);
      }

      const agent = await harness.createTestAgent({
        name: `Test Browser Download (${Date.now()})`,
        toolIds: ['p1_browser'],
      });

      const sessionId = `download-e2e-${Date.now()}`;

      const navigate = await harness.executeTool(
        'p1_browser',
        {
          action: 'navigate',
          url: 'https://example.com',
          reason: 'Create a browser window for download test',
        },
        agent.id,
        { sessionId, timeout: 90000 }
      );

      if (!navigate.success) {
        throw new Error(navigate.error ?? navigate.response ?? 'Navigate failed');
      }

      const windowId = harness.extractWindowId(navigate);
      if (!windowId) {
        throw new Error(`Navigate did not return windowId: ${JSON.stringify(navigate.rawResult?._meta)}`);
      }

      // Use httpbin.org which has permissive CORS headers (unlike wikimedia)
      const url = 'https://httpbin.org/image/png';

      const download = await harness.executeTool(
        'p1_browser',
        {
          action: 'download_file',
          windowId,
          url,
          file_name: `test-download-${Date.now()}.png`,
          reason: 'Download a test image file',
        },
        agent.id,
        { sessionId, timeout: 90000 }
      );

      if (!download.success) {
        throw new Error(download.error ?? download.response ?? 'Download tool failed');
      }

      // Check for tool error in meta (indicates tool execution failed)
      if (download.rawResult?._meta?.agentToolError) {
        throw new Error(
          `Download tool error: ${download.response || JSON.stringify(download.rawResult?._meta)}`
        );
      }

      const streamId: string | undefined =
        (download.rawResult?._meta?.streamId as string | undefined) ??
        (download.rawResult?.streamId as string | undefined);

      if (!streamId) {
        throw new Error(`Download tool did not return streamId: ${JSON.stringify(download.rawResult?._meta)}`);
      }

      const timeoutMs = 90000;
      const start = Date.now();
      let last: any = null;

      while (Date.now() - start < timeoutMs) {
        const progress = await harness.executeTool(
          'p1_browser',
          { action: 'check_download_progress', streamId },
          agent.id,
          { sessionId, timeout: 30000 }
        );

        last = progress.rawResult;
        const status: string | undefined = progress.rawResult?._meta?.status;

        if (status === 'completed') {
          const filePath: string | undefined = progress.rawResult?._meta?.filePath;
          expect(typeof filePath).toBe('string');
          expect(filePath && fs.existsSync(filePath)).toBe(true);
          if (filePath && fs.existsSync(filePath)) {
            const stats = fs.statSync(filePath);
            expect(stats.size).toBeGreaterThan(0);
          }
          return;
        }

        if (status === 'error') {
          throw new Error(progress.error ?? progress.response ?? 'Download reported error');
        }

        await sleep(1000);
      }

      throw new Error(
        `Timed out waiting for download to complete. Last payload: ${JSON.stringify(last)}`
      );
    },
    120000
  );
});
