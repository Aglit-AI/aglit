import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ScreenVisionService } from '../../../../packages/desktop-app/api/src/services/vision/screen-vision-service';
import type { ScreenVisionPayload } from '../../../../packages/desktop-app/api/src/services/vision/screen-vision-service';

jest.setTimeout(120000);

const FIXTURE_DIR = path.join(
  process.cwd(),
  'packages/desktop-app/api/src/services/vision/__tests__/fixtures'
);
const BLENDER_SCREENSHOT = path.join(FIXTURE_DIR, 'blender-file-menu.webp');
const DETECTOR_SCRIPT = path.join(
  process.cwd(),
  'packages/desktop-app/resources/vision/detector.py'
);

const hasDetector = fs.existsSync(DETECTOR_SCRIPT);
const hasFixture = fs.existsSync(BLENDER_SCREENSHOT);
const describeIfReady = hasDetector && hasFixture ? describe : describe.skip;

describeIfReady('ScreenVision detector (Blender fixture)', () => {
  let service: ScreenVisionService;

  beforeAll(() => {
    process.env.AGLIT_VISION_SCRIPT = DETECTOR_SCRIPT;
    process.env.AGLIT_VISION_DOWNSCALE_WIDTH =
      process.env.AGLIT_VISION_DOWNSCALE_WIDTH ?? '1280';
    service = new ScreenVisionService();
  });

  afterAll(() => {
    const worker = (service as unknown as { worker?: { process?: { kill: () => void } } }).worker;
    worker?.process?.kill();
  });

  it('detects File/Edit/Render menu entries near the top-left corner', async () => {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-test-'));
    let payload: ScreenVisionPayload;
    try {
      const result = await service.analyzeScreenshot({
        imagePath: BLENDER_SCREENSHOT,
        outputDir,
        metadata: { fixture: 'blender-file-menu' },
      });
      payload = result.payload;
    } finally {
      fs.rmSync(outputDir, { recursive: true, force: true });
    }

    const lookup = (label: string) => {
      const normalizedTarget = label.replace(/\s+/g, '').toLowerCase();
      // e = elements, t = text
      return payload.e.find(element => {
        if (typeof element.t !== 'string') {
          return false;
        }
        const normalizedText = element.t.replace(/\s+/g, '').toLowerCase();
        return normalizedText.includes(normalizedTarget);
      });
    };

    const fileEntry = lookup('file');
    const editEntry = lookup('edit');
    const renderEntry = lookup('render');

    expect(fileEntry).toBeDefined();
    expect(editEntry).toBeDefined();
    expect(renderEntry).toBeDefined();

    if (!fileEntry || !editEntry || !renderEntry) {
      return;
    }

    // b = bbox [x, y, width, height]
    expect(fileEntry.b[1]).toBeLessThan(220); // y
    expect(fileEntry.b[0]).toBeGreaterThan(100); // x
    expect(fileEntry.b[0]).toBeLessThan(260); // x

    expect(editEntry.b[0]).toBeGreaterThan(fileEntry.b[0]); // x
    expect(renderEntry.b[0]).toBeGreaterThan(editEntry.b[0]); // x

    const menuYs = [fileEntry.b[1], editEntry.b[1], renderEntry.b[1]]; // y values
    const verticalSpread = Math.max(...menuYs) - Math.min(...menuYs);
    expect(verticalSpread).toBeLessThan(15);
  });
});
