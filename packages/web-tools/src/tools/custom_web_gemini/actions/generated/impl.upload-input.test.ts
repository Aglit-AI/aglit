import { describe, expect, it } from '@jest/globals';

import { normalizeUploadInputForSdk } from './impl';

describe('custom_web_gemini upload input normalization', () => {
  it('maps imageFilePaths into fileAssetPaths', () => {
    const normalized = normalizeUploadInputForSdk({
      imageFilePaths: ['/tmp/photo-1.jpg', '/tmp/photo-2.jpg'],
      prompt: 'test',
    });

    expect(normalized.fileAssetPaths).toEqual(['/tmp/photo-1.jpg', '/tmp/photo-2.jpg']);
  });
});
