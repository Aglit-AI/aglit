import * as path from 'path';
import { PathManager } from './path-manager';

describe('PathManager.getCloudflaredBinaryCandidates', () => {
  it('includes the userData/bin install location', () => {
    const candidates = PathManager.getCloudflaredBinaryCandidates();
    const binaryNames =
      process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];
    const userDataPath = PathManager.getUserDataPath();

    binaryNames.forEach(binaryName => {
      const expectedPath = path.resolve(path.join(userDataPath, 'bin', binaryName));
      expect(candidates).toContain(expectedPath);
    });
  });
});
