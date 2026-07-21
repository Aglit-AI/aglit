import { describe, expect, it } from '@jest/globals';

import {
  resolveChatInputPlaceholder,
  resolveChatInputPlaceholderHints,
} from './chatInputPlaceholder';

describe('resolveChatInputPlaceholderHints', () => {
  it('normalizes backend example phrases for placeholder rotation', () => {
    expect(
      resolveChatInputPlaceholderHints([
        '  Summarize my unread email  ',
        '',
        'summarize my unread email',
        'Plan my week',
      ])
    ).toEqual(['Summarize my unread email', 'Plan my week']);
  });

  it('keeps the compact fallback when no valid example phrase exists', () => {
    expect(resolveChatInputPlaceholderHints(undefined)).toEqual(['Aa']);
    expect(resolveChatInputPlaceholderHints([' ', ''])).toEqual(['Aa']);
  });
});

describe('resolveChatInputPlaceholder', () => {
  it('preserves explicit placeholder precedence over a rotating example', () => {
    expect(
      resolveChatInputPlaceholder({
        explicitPlaceholder: 'Reply to Allen',
        rotatingPlaceholder: 'Plan my week',
      })
    ).toBe('Reply to Allen');
  });

  it('uses the rotating example when no explicit placeholder is provided', () => {
    expect(
      resolveChatInputPlaceholder({
        rotatingPlaceholder: '  Plan my week  ',
      })
    ).toBe('Plan my week');
  });

  it('uses a descriptive fallback when no placeholder hint is available', () => {
    expect(resolveChatInputPlaceholder({})).toBe('Ask a follow-up question…');
  });
});
