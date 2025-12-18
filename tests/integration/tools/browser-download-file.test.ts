/**
 * Integration test for p1_browser_download_file + p1_browser_check_download_progress.
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *   - Browser automation allowed for the chosen browser (e.g. macOS "Allow JavaScript from Apple Events")
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js tests/integration/tools/browser-download-file.test.ts --runInBand
 */

import * as fs from 'fs';
import { TestHarness } from '../helpers/tool-test-harness';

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
        toolIds: [
          'p1_browser_navigate',
          'p1_browser_download_file',
          'p1_browser_check_download_progress',
        ],
      });

      const sessionId = `download-e2e-${Date.now()}`;

      const navigate = await harness.executeTool(
        'p1_browser_navigate',
        {
          url: 'https://example.com',
          browserType: 'chrome',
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

      const url =
        'https://upload.wikimedia.org/wikipedia/commons/1/15/Cat_August_2010-4.jpg';

      const download = await harness.executeTool(
        'p1_browser_download_file',
        {
          windowId,
          url,
          file_name: `cat-e2e-${Date.now()}.jpg`,
          reason: 'Download a test image file',
        },
        agent.id,
        { sessionId: `download-e2e-${Date.now()}-no-session`, timeout: 90000 }
      );

      if (!download.success) {
        throw new Error(download.error ?? download.response ?? 'Download tool failed');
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
          'p1_browser_check_download_progress',
          { streamId },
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

