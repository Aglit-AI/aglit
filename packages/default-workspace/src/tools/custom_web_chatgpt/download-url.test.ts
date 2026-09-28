import {
  normalizeChatgptDownloadUrl,
  resolveChatgptDownloadCandidates,
  resolveChatgptDownloadUrl,
} from './download-url';

describe('custom_web_chatgpt download URL selection', () => {
  it('keeps thumbnail marker on ChatGPT estuary URLs', () => {
    const raw =
      'https://chatgpt.com/backend-api/estuary/content?id=529672f746ca2df%23file_123%23thumbnail&cp=pri';
    expect(normalizeChatgptDownloadUrl(raw)).toBe(raw);
  });

  it('adds thumbnail marker for ChatGPT estuary file ids when missing', () => {
    const raw = 'https://chatgpt.com/backend-api/estuary/content?id=file_123&cp=pri';
    expect(normalizeChatgptDownloadUrl(raw)).toBe(
      'https://chatgpt.com/backend-api/estuary/content?id=file_123%23thumbnail&cp=pri'
    );
  });

  it('keeps signed ChatGPT estuary file URLs unchanged', () => {
    const raw =
      'https://chatgpt.com/backend-api/estuary/content?id=file_123&ts=491948&p=fs&cid=1&sig=abc123&v=0';
    expect(normalizeChatgptDownloadUrl(raw)).toBe(raw);
  });

  it('prefers direct candidate src over estuary href', () => {
    const selected = resolveChatgptDownloadUrl({
      candidate: {
        src: 'https://files.oaiusercontent.com/file-abc123/image.png',
        href: 'https://chatgpt.com/backend-api/estuary/content?id=file_123%23thumbnail&cp=pri',
      },
    });
    expect(selected).toBe('https://files.oaiusercontent.com/file-abc123/image.png');
  });

  it('prefers chatgpt file download artifacts over inline estuary images', () => {
    const selected = resolveChatgptDownloadUrl({
      candidate: {
        src: 'https://chatgpt.com/backend-api/estuary/content?id=file_123%23thumbnail&cp=pri',
      },
      imageUrls: [
        'https://chatgpt.com/backend-api/estuary/content?id=file_123%23thumbnail&cp=pri',
        'https://chatgpt.com/backend-api/files/download/file_123?conversation_id=abc&inline=false',
      ],
    });
    expect(selected).toBe(
      'https://chatgpt.com/backend-api/files/download/file_123?conversation_id=abc&inline=false'
    );
  });

  it('falls back to latest non-template URL when candidate is unusable', () => {
    const selected = resolveChatgptDownloadUrl({
      candidate: {
        src: 'https://persistent.oaistatic.com/images-app/plushie_v2.webp',
      },
      imageUrls: [
        'https://persistent.oaistatic.com/images-app/style_me.webp',
        'https://chatgpt.com/backend-api/estuary/content?id=file_old%23thumbnail&cp=pri',
        'https://chatgpt.com/backend-api/estuary/content?id=file_latest%23thumbnail&cp=pri',
      ],
    });
    expect(selected).toBe(
      'https://chatgpt.com/backend-api/estuary/content?id=file_latest%23thumbnail&cp=pri'
    );
  });

  it('returns prioritized candidates with direct URLs first', () => {
    const candidates = resolveChatgptDownloadCandidates({
      candidate: {
        src: 'https://files.oaiusercontent.com/file-primary/result.webp',
        href: 'https://chatgpt.com/backend-api/estuary/content?id=file_primary%23thumbnail&cp=pri',
      },
      imageUrls: [
        'https://chatgpt.com/backend-api/estuary/content?id=file_old%23thumbnail&cp=pri',
        'https://files.oaiusercontent.com/file-fallback/result.png',
      ],
    });
    expect(candidates[0]).toBe('https://files.oaiusercontent.com/file-primary/result.webp');
    expect(candidates).toContain(
      'https://chatgpt.com/backend-api/estuary/content?id=file_primary%23thumbnail&cp=pri'
    );
  });

  it('includes both estuary variants when a plain file id is provided', () => {
    const candidates = resolveChatgptDownloadCandidates({
      candidate: {
        src: 'https://chatgpt.com/backend-api/estuary/content?id=file_123&cp=pri',
      },
    });
    expect(candidates).toContain(
      'https://chatgpt.com/backend-api/estuary/content?id=file_123&cp=pri'
    );
    expect(candidates).toContain(
      'https://chatgpt.com/backend-api/estuary/content?id=file_123%23thumbnail&cp=pri'
    );
  });

  it('adds non-thumbnail fallback when candidate already has thumbnail marker', () => {
    const candidates = resolveChatgptDownloadCandidates({
      candidate: {
        src: 'https://chatgpt.com/backend-api/estuary/content?id=file_123%23thumbnail&cp=pri',
      },
    });
    expect(candidates).toContain(
      'https://chatgpt.com/backend-api/estuary/content?id=file_123%23thumbnail&cp=pri'
    );
    expect(candidates).toContain(
      'https://chatgpt.com/backend-api/estuary/content?id=file_123&cp=pri'
    );
  });
});
