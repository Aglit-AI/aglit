import { resolveProxyPath } from '../models-worker';

describe('native Codex catalog routing', () => {
  it('recovers the native protocol for running signers without changing generic catalog or generation routes', () => {
    expect(
      resolveProxyPath(
        'https://console.aglit.ai/api/models/v1/models?client_version=0.155.1&extra=kept',
        'GET'
      )
    ).toBe('/backend-api/codex/models?client_version=0.155.1&extra=kept');
    expect(
      resolveProxyPath(
        'https://console.aglit.ai/api/models/backend-api/codex/models?client_version=0.155.1',
        'GET'
      )
    ).toBe('/backend-api/codex/models?client_version=0.155.1');
    expect(resolveProxyPath('https://console.aglit.ai/api/models/v1/models', 'GET')).toBe(
      '/v1/models'
    );
    expect(
      resolveProxyPath('https://console.aglit.ai/api/models/v1/models?client_version=', 'GET')
    ).toBe('/v1/models?client_version=');
    expect(
      resolveProxyPath(
        'https://console.aglit.ai/api/models/v1/responses?client_version=0.155.1',
        'POST'
      )
    ).toBe('/v1/responses?client_version=0.155.1');
  });
});
