import { __webActionsTestUtils } from './web-actions';

describe('web-sdk grok media helpers', () => {
  it('resolves explicit imagineType over prompt inference', () => {
    const resolved = __webActionsTestUtils.resolveGrokImagineType(
      { imagineType: 'video' },
      'make a still portrait',
      undefined
    );
    expect(resolved).toBe('video');
  });

  it('does not fall back to image urls when video is requested', () => {
    const picked = __webActionsTestUtils.pickBestGrokMediaUrls(
      ['https://example.com/result.png'],
      'video'
    );
    expect(picked).toEqual([]);
  });

  it('applies grok imagine timeout defaults and explicit overrides', () => {
    const defaultVideoGen = __webActionsTestUtils.resolveGenerationTimeoutMs({}, 'video');
    const defaultVideoDownload = __webActionsTestUtils.resolveDownloadResultTimeoutMs(
      {},
      defaultVideoGen,
      'video'
    );
    expect(defaultVideoGen).toBe(120000);
    expect(defaultVideoDownload).toBe(120000);

    const explicitGen = __webActionsTestUtils.resolveGenerationTimeoutMs(
      { generationTimeoutMs: 300000 },
      'video'
    );
    const explicitDownload = __webActionsTestUtils.resolveDownloadResultTimeoutMs(
      { downloadResultTimeoutMs: 180000 },
      explicitGen,
      'video'
    );
    expect(explicitGen).toBe(300000);
    expect(explicitDownload).toBe(180000);
  });
});
