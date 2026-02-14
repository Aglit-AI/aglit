import * as path from 'path';
import { PathManager } from './path-manager';

describe('PathManager.getCloudflaredBinaryCandidates', () => {
  it('does not include userData/bin fallback paths', () => {
    const candidates = PathManager.getCloudflaredBinaryCandidates();
    const binaryNames =
      process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];
    const userDataPath = PathManager.getUserDataPath();

    binaryNames.forEach(binaryName => {
      const fallbackPath = path.resolve(path.join(userDataPath, 'bin', binaryName));
      expect(candidates).not.toContain(fallbackPath);
    });
  });

  it('includes the bundled runtime node_modules cloudflared path when runtime root is available', () => {
    const runtimeRoot = PathManager.getCanonicalRuntimeRoot();
    if (!runtimeRoot) {
      return;
    }

    const candidates = PathManager.getCloudflaredBinaryCandidates();
    const binaryNames =
      process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];

    binaryNames.forEach(binaryName => {
      const expectedPath = path.resolve(
        path.join(runtimeRoot, 'node_modules', 'cloudflared', 'bin', binaryName)
      );
      expect(candidates).toContain(expectedPath);
    });
  });
});
