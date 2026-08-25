import { describe, expect, it } from '@jest/globals';

import { normalizeProxiedResponseHeaders } from '../remote-access/worker-app';

describe('normalizeProxiedResponseHeaders', () => {
  it('removes standard and connection-nominated hop-by-hop headers', () => {
    const headers = normalizeProxiedResponseHeaders(
      new Headers({
        connection: 'keep-alive, x-runtime-hop',
        'content-type': 'application/json',
        'keep-alive': 'timeout=5',
        'transfer-encoding': 'chunked',
        'x-runtime-hop': 'must-not-cross-proxy',
        'x-runtime-result': 'preserved',
      })
    );

    expect(headers.get('connection')).toBeNull();
    expect(headers.get('keep-alive')).toBeNull();
    expect(headers.get('transfer-encoding')).toBeNull();
    expect(headers.get('x-runtime-hop')).toBeNull();
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-runtime-result')).toBe('preserved');
  });
});
