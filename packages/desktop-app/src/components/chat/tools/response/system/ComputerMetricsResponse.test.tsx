import { describe, expect, it } from '@jest/globals';
import { renderToStaticMarkup } from 'react-dom/server.node';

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

  it('shows an unavailable state when capture fails', () => {
    const markup = renderToStaticMarkup(
      <ComputerMetricsResponse args={{ action: 'computer_metrics' }} isError result={null} />
    );

    expect(markup).toContain('Computer metrics unavailable');
    expect(markup).toContain('could not be captured');
  });
});
