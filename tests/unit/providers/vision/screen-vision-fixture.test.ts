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

describe('ScreenVision detector (Blender fixture)', () => {
  let service: ScreenVisionService;

  beforeAll(() => {
    if (!fs.existsSync(DETECTOR_SCRIPT)) {
      throw new Error(`Vision detector script missing at ${DETECTOR_SCRIPT}`);
    }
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
    if (!fs.existsSync(BLENDER_SCREENSHOT)) {
      throw new Error('Blender fixture screenshot missing');
    }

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
      return payload.elements.find(element => {
        if (typeof element.text !== 'string') {
          return false;
        }
        const normalizedText = element.text.replace(/\s+/g, '').toLowerCase();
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

    expect(fileEntry.bbox.y).toBeLessThan(220);
    expect(fileEntry.bbox.x).toBeGreaterThan(100);
    expect(fileEntry.bbox.x).toBeLessThan(260);

    expect(editEntry.bbox.x).toBeGreaterThan(fileEntry.bbox.x);
    expect(renderEntry.bbox.x).toBeGreaterThan(editEntry.bbox.x);

    const menuYs = [fileEntry.bbox.y, editEntry.bbox.y, renderEntry.bbox.y];
    const verticalSpread = Math.max(...menuYs) - Math.min(...menuYs);
    expect(verticalSpread).toBeLessThan(15);
  });
});
