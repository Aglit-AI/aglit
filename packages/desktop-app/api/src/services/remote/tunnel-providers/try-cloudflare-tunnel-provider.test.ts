import fs from 'fs';
import os from 'os';
import path from 'path';
import { TryCloudflareTunnelProvider } from './try-cloudflare-tunnel-provider';

describe('TryCloudflareTunnelProvider', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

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
});
