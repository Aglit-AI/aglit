import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  isExpectedCloudflareClientAbort,
  TryCloudflareTunnelProvider,
} from './try-cloudflare-tunnel-provider';

describe('TryCloudflareTunnelProvider', () => {
  const originalEnv = process.env;

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = originalEnv;
  });

  const withEnv = (env: NodeJS.ProcessEnv) => {
    process.env = { ...originalEnv, ...env };
  };

  it('prefers an executable unpacked binary over a packed app.asar candidate', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-cloudflared-'));
    const packedCandidate = path.join(
      tempRoot,
      'Resources',
      'app.asar',
      'node_modules',
      'cloudflared',
      'bin',
      'cloudflared'
    );
    const unpackedCandidate = path.join(
      tempRoot,
      'Resources',
      'app.asar.unpacked',
      'node_modules',
      'cloudflared',
      'bin',
      'cloudflared'
    );

    fs.mkdirSync(path.dirname(packedCandidate), { recursive: true });
    fs.mkdirSync(path.dirname(unpackedCandidate), { recursive: true });
    fs.writeFileSync(packedCandidate, 'packed');
    fs.writeFileSync(unpackedCandidate, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(unpackedCandidate, 0o755);

    const provider = new TryCloudflareTunnelProvider({
      binaryPathCandidates: [packedCandidate, unpackedCandidate],
    });

    expect((provider as any).resolveBinaryPath({ suppressErrors: false })).toBe(unpackedCandidate);
  });

  it('classifies routine client-aborted proxy requests separately from tunnel failures', () => {
    expect(
      isExpectedCloudflareClientAbort(
        'ERR error="Incoming request ended abruptly: context canceled" connIndex=1'
      )
    ).toBe(true);
    expect(
      isExpectedCloudflareClientAbort(
        'ERR failed to serve incoming request error="Failed to proxy HTTP: context canceled"'
      )
    ).toBe(true);
    expect(
      isExpectedCloudflareClientAbort(
        'ERR failed to serve incoming request error="Failed to proxy HTTP: http2: stream closed"'
      )
    ).toBe(true);
    expect(
      isExpectedCloudflareClientAbort(
        'ERR failed to serve incoming request error="http2: stream closed"'
      )
    ).toBe(true);
    expect(
      isExpectedCloudflareClientAbort('ERR failed to connect to origin: connection refused')
    ).toBe(false);
    expect(
      isExpectedCloudflareClientAbort('ERR control stream encountered a failure while serving')
    ).toBe(false);
  });

  it('skips executable candidates that cannot report a cloudflared version', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-cloudflared-'));
    const badCandidate = path.join(tempRoot, 'bad-cloudflared');
    const goodCandidate = path.join(tempRoot, 'good-cloudflared');

    fs.writeFileSync(badCandidate, '#!/bin/sh\nexit 126\n');
    fs.writeFileSync(goodCandidate, '#!/bin/sh\necho "cloudflared version test"\n');
    fs.chmodSync(badCandidate, 0o755);
    fs.chmodSync(goodCandidate, 0o755);

    const provider = new TryCloudflareTunnelProvider({
      binaryPathCandidates: [badCandidate, goodCandidate],
    });

    expect((provider as any).resolveBinaryPath({ suppressErrors: false })).toBe(goodCandidate);
  });

  it('derives the named tunnel hostname from the managed device id', () => {
    withEnv({
      AGLIT_REMOTE_ACCESS_DEVICE_ID: '17c125cde5b5f413',
    });
    delete process.env.AGLIT_DEVICE_API_ORIGIN;

    const provider = new TryCloudflareTunnelProvider({ binaryPathCandidates: [] });

    expect(provider.getConfiguredTunnelUrl({ localPort: 49118 })).toBe(
      '17c125cde5b5f413-api.aglit.ai'
    );
    expect(provider.isManagedHostname('17c125cde5b5f413-api.aglit.ai')).toBe(true);
  });

  it('uses AGLIT_DEVICE_API_ORIGIN without inserting an api-dev label', () => {
    withEnv({
      AGLIT_REMOTE_ACCESS_DEVICE_ID: '17c125cde5b5f413',
      AGLIT_DEVICE_API_ORIGIN: 'https://{deviceId}-api.aglit.app',
    });

    const provider = new TryCloudflareTunnelProvider({ binaryPathCandidates: [] });

    expect(provider.getConfiguredTunnelUrl({ localPort: 49118 })).toBe(
      '17c125cde5b5f413-api.aglit.app'
    );
    expect(provider.isManagedHostname('17c125cde5b5f413-api.aglit.app')).toBe(true);
    expect(provider.isManagedHostname('17c125cde5b5f413-api-dev.aglit.app')).toBe(false);
  });

  it('does not derive a hostname from an invalid device id', () => {
    withEnv({
      AGLIT_REMOTE_ACCESS_DEVICE_ID: '../bad-device',
    });

    const provider = new TryCloudflareTunnelProvider({ binaryPathCandidates: [] });

    expect(provider.getConfiguredTunnelUrl({ localPort: 49118 })).toBeNull();
  });

  it('uses the connector token supplied by device registration metadata', () => {
    const provider = new TryCloudflareTunnelProvider({ binaryPathCandidates: [] });

    expect(
      (provider as any).resolveTunnelToken({
        metadata: {
          cloudflareTunnelToken: 'registration-token',
        },
      })
    ).toBe('registration-token');
  });

  it('prefers an explicit local port over the process remote access port', () => {
    withEnv({
      REMOTE_ACCESS_SERVER_PORT: '49238',
    });
    const provider = new TryCloudflareTunnelProvider({ binaryPathCandidates: [] });

    expect(
      (provider as any).resolveTargetPort({
        localPort: 49118,
        metadata: { purpose: 'user-remote-access' },
      })
    ).toBe(49118);
  });
});
