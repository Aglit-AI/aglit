import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import sharp from 'sharp';

import {
  cropProofImage,
  isEffectivelyBlackProofImage,
  normalizeProofBoundingBox,
} from './proof-image-quality';

describe('proof image quality', () => {
  it('accepts only positive normalized bounding boxes contained by the image', () => {
    expect(normalizeProofBoundingBox({ x: 0.1, y: 0.2, width: 0.5, height: 0.4 })).toEqual({
      x: 0.1,
      y: 0.2,
      width: 0.5,
      height: 0.4,
    });
    expect(normalizeProofBoundingBox({ x: 0.8, y: 0, width: 0.3, height: 1 })).toBeUndefined();
    expect(normalizeProofBoundingBox({ x: 0, y: 0, width: 0, height: 1 })).toBeUndefined();
  });

  it('distinguishes solid black frames from dark frames with visible content', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-quality-'));
    const blackPath = path.join(directory, 'black.png');
    const visiblePath = path.join(directory, 'visible.png');
    try {
      await sharp({
        create: { width: 100, height: 100, channels: 3, background: '#000000' },
      }).png().toFile(blackPath);
      await sharp({
        create: { width: 100, height: 100, channels: 3, background: '#000000' },
      })
        .composite([
          {
            input: Buffer.from('<svg width="100" height="100"><rect x="30" y="30" width="40" height="40" fill="white"/></svg>'),
          },
        ])
        .png()
        .toFile(visiblePath);

      await expect(isEffectivelyBlackProofImage(blackPath)).resolves.toBe(true);
      await expect(isEffectivelyBlackProofImage(visiblePath)).resolves.toBe(false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('crops a normalized proof region into a session-scoped artifact', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-crop-'));
    const sourcePath = path.join(directory, 'source.png');
    try {
      await sharp({
        create: { width: 200, height: 100, channels: 3, background: '#ffffff' },
      }).png().toFile(sourcePath);
      const outputPath = await cropProofImage({
        sourcePath,
        sessionPath: directory,
        boundingBox: { x: 0.25, y: 0.2, width: 0.5, height: 0.6 },
      });

      expect(outputPath).toContain(path.join(directory, 'proof-crops'));
      await expect(sharp(outputPath).metadata()).resolves.toMatchObject({
        width: 100,
        height: 60,
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
