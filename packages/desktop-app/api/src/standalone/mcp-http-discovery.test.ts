import { isMcpHttpHealthReady, readPublishedMcpHttpPort } from './mcp-http-discovery';

describe('MCP localhost HTTP discovery', () => {
  it('rejects healthy legacy remote access on 49118 and accepts its published main runtime', () => {
    expect(
      isMcpHttpHealthReady(200, { status: 'ok', server: 'remote-access', generationId: null })
    ).toBe(false);
    expect(readPublishedMcpHttpPort({ httpBaseUrl: 'http://127.0.0.1:49117' })).toBe('49117');
    expect(
      isMcpHttpHealthReady(200, { status: 'ok', mcpServer: 'running', generationId: null })
    ).toBe(true);
  });
  it('accepts an actual stable supervisor and rejects unavailable or non-JSON health', () => {
    expect(
      isMcpHttpHealthReady(200, {
        status: 'ok',
        server: 'deploy-supervisor',
        activeGenerationId: 'generation-a',
      })
    ).toBe(true);
    expect(isMcpHttpHealthReady(200, { status: 'degraded', server: 'deploy-supervisor' })).toBe(
      true
    );
    expect(isMcpHttpHealthReady(503, { status: 'ok', server: 'deploy-supervisor' })).toBe(false);
    expect(isMcpHttpHealthReady(200, '<html>fallback</html>')).toBe(false);
    expect(isMcpHttpHealthReady(200, { status: 'ok' })).toBe(false);
  });
  it('accepts the source API health contract only after all SDK services are mounted', () => {
    expect(
      isMcpHttpHealthReady(200, {
        status: 'ok',
        mode: 'standalone',
        services: ['agents', 'chat', 'tools'],
      })
    ).toBe(true);
    expect(
      isMcpHttpHealthReady(200, {
        status: 'starting',
        mode: 'standalone-hmr',
        services: ['agents', 'chat', 'tools'],
      })
    ).toBe(false);
    expect(
      isMcpHttpHealthReady(200, {
        status: 'ok',
        mode: 'standalone',
        services: ['chat'],
      })
    ).toBe(false);
    expect(
      isMcpHttpHealthReady(200, {
        status: 'ok',
        server: 'remote-access',
        mode: 'standalone',
        services: ['agents', 'chat', 'tools'],
      })
    ).toBe(false);
  });
  it.each([
    'https://example.com:49117',
    'http://example.com:49117',
    'http://user:secret@localhost:49117',
    'http://localhost:49117/remote-access',
    'http://localhost:49117?deviceId=other',
    'invalid',
  ])('rejects unsupported published endpoints: %s', httpBaseUrl => {
    expect(readPublishedMcpHttpPort({ httpBaseUrl })).toBeNull();
  });
});
