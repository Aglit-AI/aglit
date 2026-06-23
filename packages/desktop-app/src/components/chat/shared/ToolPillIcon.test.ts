import { describe, expect, it } from '@jest/globals';

import { isEmojiToolPillIcon, sanitizeToolPillIconSrc } from './ToolPillIcon';

describe('sanitizeToolPillIconSrc', () => {
  it('accepts https icon urls', () => {
    expect(
      sanitizeToolPillIconSrc('https://www.google.com/s2/favicons?sz=64&domain_url=https://google.com')
    ).toBe('https://www.google.com/s2/favicons?sz=64&domain_url=https://google.com');
  });

  it('accepts localhost http urls for local dev assets', () => {
    expect(sanitizeToolPillIconSrc('http://localhost:5173/icon.png')).toBe(
      'http://localhost:5173/icon.png'
    );
  });

  it('accepts base64 image data uris', () => {
    expect(sanitizeToolPillIconSrc('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==')).toBe(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
    );
  });

  it('accepts utf8 svg image data uris', () => {
    expect(
      sanitizeToolPillIconSrc(
        'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E'
      )
    ).toBe(
      'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E'
    );
  });

  it('rejects non-image data uris and unsafe schemes', () => {
    expect(sanitizeToolPillIconSrc('data:text/html;base64,PGgxPkhlbGxvPC9oMT4=')).toBeNull();
    expect(sanitizeToolPillIconSrc('javascript:alert(1)')).toBeNull();
    expect(sanitizeToolPillIconSrc('file:///tmp/icon.png')).toBeNull();
  });

  it('treats emoji app icons as inline icons instead of image assets', () => {
    expect(sanitizeToolPillIconSrc('🔎')).toBeNull();
    expect(isEmojiToolPillIcon('🔎')).toBe(true);
    expect(isEmojiToolPillIcon('📁')).toBe(true);
  });
});
