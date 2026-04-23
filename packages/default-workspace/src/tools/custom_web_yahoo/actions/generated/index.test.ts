/// <reference types="jest" />

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const runToolActionMock = jest.fn(async (context: unknown) => ({
  success: true,
  action: (context as { action?: string }).action ?? 'unknown',
}));

jest.unstable_mockModule('./impl', () => ({
  runToolAction: runToolActionMock,
}));

const { GENERATED_ACTION_HANDLERS } = await import('./index');

describe('custom_web_yahoo generated action handlers', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('routes latest_news through the shared implementation', async () => {
    const context = {
      toolId: 'custom_web_yahoo',
      action: 'latest_news',
      input: { waitMs: 0 },
    };

    const result = await GENERATED_ACTION_HANDLERS.latest_news(context as any);

    expect(runToolActionMock).toHaveBeenCalledWith(context);
    expect(result).toMatchObject({ success: true, action: 'latest_news' });
  });
});
