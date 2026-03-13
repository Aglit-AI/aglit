import { describe, expect, it } from '@jest/globals';

import { normalizeUploadInputForSdk } from './impl';

describe('custom_web_chatgpt upload input normalization', () => {
  it('maps imageFilePath into fileAssetPaths', () => {
    const normalized = normalizeUploadInputForSdk({
      imageFilePath: '/tmp/photo.jpg',
      prompt: 'test',
    });

    expect(normalized.fileAssetPaths).toEqual(['/tmp/photo.jpg']);
  });
});
