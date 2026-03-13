import { describe, expect, it } from '@jest/globals';

import { normalizeUploadInputForSdk } from './impl';

describe('custom_web_suno upload input normalization', () => {
  it('maps audioFilePath into fileAssetPaths', () => {
    const normalized = normalizeUploadInputForSdk({
      audioFilePath: '/tmp/source.wav',
      prompt: 'test',
    });

    expect(normalized.fileAssetPaths).toEqual(['/tmp/source.wav']);
  });
});
