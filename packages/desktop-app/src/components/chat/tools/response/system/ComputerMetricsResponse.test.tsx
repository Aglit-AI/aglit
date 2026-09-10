import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it } from '@jest/globals';

import { ComputerMetricsResponse } from './ComputerMetricsResponse';

describe('ComputerMetricsResponse', () => {
  it('renders a concise system and Aglit resource summary', () => {
    const markup = renderToStaticMarkup(
      <ComputerMetricsResponse
        args={{ action: 'computer_metrics' }}
        result={{
          capturedAt: '2026-07-17T18:38:25.453Z',
          system: {
            cpuPercent: 72.8,
            cpuCoreCount: 8,
            memoryUsedBytes: 10_453_090_304,
            memoryPercent: 69.5,
            diskUsedBytes: 275_712_950_272,
            diskPercent: 78.9,
          },
          aglit: {
            cpuPercent: 1,
            memoryUsedBytes: 2_047_885_312,
            processCount: 4,
          },
        }}
      />
    );

    expect(markup).toContain('Computer metrics');
    expect(markup).toContain('73%');
    expect(markup).toContain('70%');
    expect(markup).toContain('79%');
    expect(markup).toContain('8 cores');
    expect(markup).toContain('Aglit');
    expect(markup).toContain('1.0% CPU');
    expect(markup).toContain('1.9 GB memory');
    expect(markup).toContain('4 processes');
    expect(markup).not.toContain('capturedAt');
  });

  it('renders available core and memory capacity when live percentages are unavailable', () => {
    const markup = renderToStaticMarkup(
      <ComputerMetricsResponse
        args={{ action: 'computer_metrics' }}
        result={{
          system: {
            cpuPercent: null,
            memoryPercent: null,
            cpuCoreCount: 6,
            memoryTotalBytes: 12_884_901_888,
          },
        }}
      />
    );
    expect(markup).toContain('6 cores');
    expect(markup).toContain('12 GB total');
    expect(markup).not.toContain('No metrics were returned');
  });

  it('renders the persisted native JSON result despite shared-session presentation metadata', () => {
    const markup = renderToStaticMarkup(
      <ComputerMetricsResponse
        args={{ action: 'computer_metrics' }}
        result={JSON.stringify({ system: { cpuCoreCount: 6, memoryTotalBytes: 12_884_901_888 } })}
        _meta={{
          provider: 'mcp',
          mode: 'one-shot',
          isExecuting: false,
          sharedChatSource: { agentId: 'mike', sessionId: 'source-session' },
          author: { kind: 'agent', id: 'mike', displayName: 'Mike' },
        }}
      />
    );
    expect(markup).toContain('6 cores');
    expect(markup).toContain('12 GB total');
    expect(markup).not.toContain('No metrics were returned');
  });

  it('shows an unavailable state when capture fails', () => {
    const markup = renderToStaticMarkup(
      <ComputerMetricsResponse args={{ action: 'computer_metrics' }} isError result={null} />
    );

    expect(markup).toContain('Computer metrics unavailable');
    expect(markup).toContain('could not be captured');
  });
});
