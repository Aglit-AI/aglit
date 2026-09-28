/// <reference types="jest" />

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const runToolMock = jest.fn(async ({ args }: { args: Record<string, unknown> }) => {
  if (args.action === 'navigate') {
    return {
      tabId: 'tab-stock-1',
      url: String(args.url || ''),
      title: 'AAPL Stock Price and Quote',
    };
  }

  if (args.action === 'execute_javascript') {
    return {
      returnValue: {
        symbol: 'AAPL',
        price: '173.18',
        change: '+1.23',
        changePercent: '+0.71%',
        marketState: 'Market open',
      },
    };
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

describe('custom_web_yahoo fetch_stock_price', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('navigates to finance quote page and extracts quote fields', async () => {
    const result = await runToolAction({
      toolId: 'custom_web_yahoo',
      action: 'fetch_stock_price',
      input: { query: 'AAPL', waitMs: 0 },
    });

    expect(result.success).toBe(true);
    expect(result.action).toBe('fetch_stock_price');
    expect(result.tabId).toBe('tab-stock-1');
    expect(String(result.url || '')).toContain('finance.yahoo.com/quote/AAPL');
    expect(result.data).toMatchObject({
      symbol: 'AAPL',
      price: '173.18',
      change: '+1.23',
      changePercent: '+0.71%',
      requestedSymbol: 'AAPL',
    });
  });
});
