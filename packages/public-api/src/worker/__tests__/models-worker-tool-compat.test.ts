import {
  removeUnsupportedInteractiveModelTools,
  shouldRetryTransientModelWorkerAttempt,
} from '../models-worker';

describe('models worker tool compatibility', () => {
  it('removes native request_user_input while preserving Aglit clarification tools', () => {
    const body = new TextEncoder().encode(
      JSON.stringify({
        model: 'gpt-5.6',
        tools: [
          { type: 'function', name: 'request_user_input' },
          { type: 'function', name: 'mcp__aglit__p1_system' },
        ],
      })
    ).buffer;
    const sanitized = removeUnsupportedInteractiveModelTools(body, '/v1/responses');
    const parsed = JSON.parse(new TextDecoder().decode(sanitized!));

    expect(parsed.tools).toEqual([{ type: 'function', name: 'mcp__aglit__p1_system' }]);
  });

  it('retries only GET/HEAD origin lookups, never POST generation', () => {
    expect(shouldRetryTransientModelWorkerAttempt('GET', 1, 5, true)).toBe(true);
    expect(shouldRetryTransientModelWorkerAttempt('POST', 1, 5, true)).toBe(false);
  });

  it('leaves malformed responses and non-response endpoints unchanged', () => {
    const body = new TextEncoder().encode('{bad json').buffer;
    expect(removeUnsupportedInteractiveModelTools(body, '/v1/models')).toBe(body);
    expect(removeUnsupportedInteractiveModelTools(body, '/v1/responses')).toBe(body);
  });
});
