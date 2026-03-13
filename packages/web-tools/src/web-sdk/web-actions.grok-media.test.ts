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
      urls: ['https://grok.com/share-images/older', 'https://grok.com/share-images/newer'],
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

  it('treats generating progress text as in-progress even with other page text', () => {
    const inProgress = __webActionsTestUtils.grokStatusTextLooksInProgress(
      'Generating 14% Cancel Video previous run done'
    );
    expect(inProgress).toBe(true);
  });

  it('does not mark unrelated status text as in-progress', () => {
    const inProgress = __webActionsTestUtils.grokStatusTextLooksInProgress(
      'Ready to imagine. No generation running.'
    );
    expect(inProgress).toBe(false);
  });

  it('filters out suno placeholder audio urls', () => {
    const picked = __webActionsTestUtils.pickBestSunoAudioUrls([
      'https://cdn1.suno.ai/sil-100.mp3',
      'https://cdn1.suno.ai/real-song-12345.mp3',
    ]);
    expect(picked).toEqual(['https://cdn1.suno.ai/real-song-12345.mp3']);
  });

  it('rejects extensionless suno stream urls', () => {
    const picked = __webActionsTestUtils.pickBestSunoAudioUrls([
      'https://cdn1.suno.ai/tracks/abc123/stream?token=test',
    ]);
    expect(picked).toEqual([]);
  });

  it('prefers downloadable mp3 over stream-like m4a candidates', () => {
    const picked = __webActionsTestUtils.pickBestSunoAudioUrls([
      'https://cdn1.suno.ai/tracks/abc123/stream.m4a?token=old',
      'https://cdn2.suno.ai/audio/generated-song.mp3?download=1',
    ]);
    expect(picked[0]).toBe('https://cdn2.suno.ai/audio/generated-song.mp3?download=1');
  });

  it('rejects non-audio suno page urls', () => {
    const picked = __webActionsTestUtils.pickBestSunoAudioUrls([
      'https://suno.com/create',
      'https://suno.com/song/abc123',
    ]);
    expect(picked).toEqual([]);
  });

  it('filters stale suno urls using canonical path matching', () => {
    const baseline = new Set<string>([
      __webActionsTestUtils.canonicalizeSunoAudioUrl(
        'https://cdn1.suno.ai/tracks/abc123/audio.mp3?token=older'
      ),
    ]);
    const fresh = __webActionsTestUtils.filterFreshSunoUrls(
      [
        'https://cdn1.suno.ai/tracks/abc123/audio.mp3?token=newer',
        'https://cdn1.suno.ai/tracks/def456/audio.mp3?token=fresh',
      ],
      baseline
    );
    expect(fresh).toEqual(['https://cdn1.suno.ai/tracks/def456/audio.mp3?token=fresh']);
  });

  it('filters stale suno audio when baseline only contains the matching song page id', () => {
    const baseline = new Set<string>();
    __webActionsTestUtils.addSunoBaselineUrls(baseline, [
      'https://suno.com/song/a0a0d250-54ce-4f3d-96c5-71f5aa50aad9',
    ]);
    const fresh = __webActionsTestUtils.filterFreshSunoUrls(
      [
        'https://cdn1.suno.ai/a0a0d250-54ce-4f3d-96c5-71f5aa50aad9.m4a',
        'https://cdn1.suno.ai/8df81ec8-3f7e-48a1-b5ef-4b86d2ba2eed.m4a',
      ],
      baseline
    );
    expect(fresh).toEqual(['https://cdn1.suno.ai/8df81ec8-3f7e-48a1-b5ef-4b86d2ba2eed.m4a']);
  });

  it('derives playable suno audio urls from fresh song links', () => {
    const derived = __webActionsTestUtils.deriveSunoSongAudioUrls([
      'https://suno.com/song/1ef08541-7b06-40d1-b6a8-42e6287fbfba',
    ]);
    expect(derived).toEqual([
      'https://cdn1.suno.ai/1ef08541-7b06-40d1-b6a8-42e6287fbfba.mp3',
      'https://cdn1.suno.ai/1ef08541-7b06-40d1-b6a8-42e6287fbfba.m4a',
    ]);
  });

  it('drops analytics urls from generic download candidates', () => {
    const picked = __webActionsTestUtils.filterDownloadCandidateUrls({
      urls: ['https://bat.bing.com/action/0?foo=bar', 'https://example.com/final-image.png'],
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

  it('uses long default wait for chatgpt media readiness when no explicit timeout is set', () => {
    const waitMs = __webActionsTestUtils.resolveChatgptReadyWaitTimeoutMs({}, 60000);
    expect(waitMs).toBe(300000);
  });

  it('honors explicit chatgpt generation timeout for readiness waits', () => {
    const waitMs = __webActionsTestUtils.resolveChatgptReadyWaitTimeoutMs(
      { generationTimeoutMs: 420000 },
      60000
    );
    expect(waitMs).toBe(420000);
  });
});
