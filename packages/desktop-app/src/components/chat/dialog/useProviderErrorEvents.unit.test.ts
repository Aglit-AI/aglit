import { isTransientProviderTransportError } from './useProviderErrorEvents';

describe('isTransientProviderTransportError', () => {
  it.each([
    'REST API error: 502 Bad Gateway',
    'REST API error: 503 Service Unavailable',
    'Tunnel Error (HTTP 504)',
    'Gateway Timeout',
    'Codex Error: Store must be set to false.',
    'X-OpenAI-Internal-Codex-Responses-Lite does not support server-side compaction.',
  ])('classifies %s as recoverable transport state', message => {
    expect(isTransientProviderTransportError(message)).toBe(true);
  });

  it.each(['REST API error: 401 Unauthorized', 'Quota exceeded', 'Invalid API key'])(
    'keeps %s as a user-actionable provider error',
    message => {
      expect(isTransientProviderTransportError(message)).toBe(false);
    }
  );
});
