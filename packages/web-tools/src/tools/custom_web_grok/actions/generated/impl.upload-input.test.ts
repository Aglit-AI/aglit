import { describe, expect, it } from '@jest/globals';

import { normalizeUploadInputForSdk } from './impl';

describe('custom_web_grok upload input normalization', () => {
  it('maps startImageFilePath into fileAssetPaths', () => {
    const normalized = normalizeUploadInputForSdk({
      startImageFilePath: '/tmp/start-image.jpg',
      prompt: 'test',
    });

    expect(normalized.fileAssetPaths).toEqual(['/tmp/start-image.jpg']);
  });
});
