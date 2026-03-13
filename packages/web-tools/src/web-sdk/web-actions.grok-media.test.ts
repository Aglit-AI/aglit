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

  it('ignores grok preview urls and prefers share-videos results', () => {
    const picked = __webActionsTestUtils.pickBestGrokMediaUrls(
      [
        'https://grok.com/preview-image?id=abc',
        'https://cdn.grok.com/video_thumbnail.mp4',
        'https://grok.com/share-videos/asset-123',
      ],
      'video'
    );
    expect(picked).toEqual(['https://grok.com/share-videos/asset-123']);
  });

  it('prefers newest grok candidate when scores tie', () => {
    const picked = __webActionsTestUtils.filterDownloadCandidateUrls({
      urls: [
        'https://grok.com/share-images/older',
        'https://grok.com/share-images/newer',
      ],
      appId: 'grok',
      expectedMediaKind: 'image',
      grokImagineType: 'image',
    });
    expect(picked).toEqual([
      'https://grok.com/share-images/newer',
      'https://grok.com/share-images/older',
    ]);
  });

  it('routes grok send_message with media intent to imagine path', () => {
    const routed = __webActionsTestUtils.shouldRouteGrokSendMessageToImagine(
      { imagineType: 'video' },
      'animate this',
      []
    );
    expect(routed).toBe(true);
  });

  it('filters out suno placeholder audio urls', () => {
    const picked = __webActionsTestUtils.pickBestSunoAudioUrls([
      'https://cdn1.suno.ai/sil-100.mp3',
      'https://cdn1.suno.ai/real-song-12345.mp3',
    ]);
    expect(picked).toEqual(['https://cdn1.suno.ai/real-song-12345.mp3']);
  });

  it('drops analytics urls from generic download candidates', () => {
    const picked = __webActionsTestUtils.filterDownloadCandidateUrls({
      urls: [
        'https://bat.bing.com/action/0?foo=bar',
        'https://example.com/final-image.png',
      ],
      appId: 'gemini',
      expectedMediaKind: 'any',
    });
    expect(picked).toEqual(['https://example.com/final-image.png']);
  });

  it('filters tiny preview image urls for gemini candidates', () => {
    const picked = __webActionsTestUtils.filterDownloadCandidateUrls({
      urls: [
        'https://example.com/result.png?width=128',
        'https://example.com/result.png?width=1024',
      ],
      appId: 'gemini',
      expectedMediaKind: 'any',
    });
    expect(picked).toEqual(['https://example.com/result.png?width=1024']);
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
