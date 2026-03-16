/// <reference types="jest" />

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const MOCK_ARTICLES = [
  { title: 'Top Story One', url: 'https://news.yahoo.com/top-story-one' },
  { title: 'Top Story Two', url: 'https://news.yahoo.com/top-story-two' },
];

const runToolMock = jest.fn(async ({ args }: { args: Record<string, unknown> }) => {
  if (args.action === 'navigate') {
    return {
      tabId: 'tab-news-1',
      url: String(args.url || ''),
      title: 'Yahoo News - Latest News & Headlines',
    };
  }

  if (args.action === 'execute_javascript') {
    return { returnValue: MOCK_ARTICLES };
  }

  return {};
});
const sleepMock = jest.fn(async () => undefined);
const unwrapToolResultMock = jest.fn((value: unknown) => value);

jest.unstable_mockModule('../../web-sdk', () => ({
  runTool: runToolMock,
  sleep: sleepMock,
  unwrapToolResult: unwrapToolResultMock,
}));

const { runToolAction } = await import('./actions/generated/impl');

describe('custom_web_yahoo latest_news', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('navigates to yahoo news and returns articles array', async () => {
    const result = await runToolAction({
      toolId: 'custom_web_yahoo',
      action: 'latest_news',
      input: { waitMs: 0 },
    });

    expect(result.success).toBe(true);
    expect(result.action).toBe('latest_news');
    expect(result.tabId).toBe('tab-news-1');
    expect(String(result.url || '')).toContain('yahoo.com/news');
    expect(result.appId).toBe('yahoo');
    expect(result.data).toMatchObject({ articles: MOCK_ARTICLES });
  });

  it('calls navigate with yahoo news URL', async () => {
    await runToolAction({
      toolId: 'custom_web_yahoo',
      action: 'latest_news',
      input: { waitMs: 0 },
    });

    const navigateCall = runToolMock.mock.calls.find(
      ([call]: any[]) => (call as any).args?.action === 'navigate'
    );
    expect(navigateCall).toBeDefined();
    const callArgs = (navigateCall![0] as any).args;
    expect(callArgs.url).toContain('yahoo.com/news');
    expect(callArgs.openInBackground).toBe(true);
  });

  it('does not pass query field in output for latest_news with no query', async () => {
    const result = await runToolAction({
      toolId: 'custom_web_yahoo',
      action: 'latest_news',
      input: { waitMs: 0 },
    });

    expect(result.query).toBeUndefined();
  });

  it('skips sleep when waitMs is 0', async () => {
    await runToolAction({
      toolId: 'custom_web_yahoo',
      action: 'latest_news',
      input: { waitMs: 0 },
    });

    expect(sleepMock).not.toHaveBeenCalled();
  });

  it('returns empty articles array when extraction fails', async () => {
    runToolMock.mockImplementation(async ({ args }: { args: Record<string, unknown> }) => {
      if (args.action === 'navigate') {
        return { tabId: 'tab-news-2', url: 'https://www.yahoo.com/news', title: 'Yahoo News' };
      }
      // execute_javascript returns non-array
      return { returnValue: null };
    });

    const result = await runToolAction({
      toolId: 'custom_web_yahoo',
      action: 'latest_news',
      input: { waitMs: 0 },
    });

    expect(result.success).toBe(true);
    expect(Array.isArray((result.data as any)?.articles)).toBe(true);
    expect((result.data as any)?.articles).toHaveLength(0);
  });
});
