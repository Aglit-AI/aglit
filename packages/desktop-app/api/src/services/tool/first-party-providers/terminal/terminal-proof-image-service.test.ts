import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { ensureSyntheticNonImageProofImage } from './terminal-proof-image-service';

jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('../../../../utils/path-manager', () => ({
  PathManager: {
    getFfmpegBinaryPath: () => '/fake/ffmpeg',
    getUserDataPath: () => '/tmp/aglit-user-data',
  },
}));

describe('terminal proof image service', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('extracts an agent-scoped still frame when proof is a video', async () => {
    const sessionPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-video-proof-'));
    const sourcePath = path.join(sessionPath, 'recordings', 'proof.mp4');
    await fsPromises.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsPromises.writeFile(sourcePath, Buffer.from('video'));

    (execFile as unknown as jest.Mock).mockImplementation(
      (_binary: string, args: string[], _options: unknown, callback: (error: Error | null) => void) => {
        fs.writeFileSync(args.at(-1)!, Buffer.from('png-frame'));
        callback(null);
      }
    );

    try {
      const result = await ensureSyntheticNonImageProofImage({
        sessionPath,
        agentId: 'aglit-agle-agent',
        sessionId: 'session-1',
        sourcePath: '/session-assets/aglit-agle-agent/session-1/recordings/proof.mp4',
      });

      expect(result).toMatch(
        /^\/session-assets\/aglit-agle-agent\/session-1\/proofs\/video-proof-frame-[a-f0-9]+\.png$/
      );
      expect(result).not.toContain('/session-assets/sessions/');
      expect(execFile).toHaveBeenCalledWith(
        '/fake/ffmpeg',
        expect.arrayContaining(['-i', sourcePath, '-frames:v', '1']),
        { timeout: 10_000 },
        expect.any(Function)
      );
    } finally {
      await fsPromises.rm(sessionPath, { recursive: true, force: true });
    }
  });

  it('preserves global session scope when synthesizing a non-image proof', async () => {
    const sessionPath = path.join('/tmp/aglit-user-data', 'sessions', 'session-global');
    const sourcePath = path.join(sessionPath, 'terminal-assets', 'proof.ansi');
    await fsPromises.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsPromises.writeFile(sourcePath, Buffer.from('validation passed'));

    try {
      const result = await ensureSyntheticNonImageProofImage({
        sessionPath,
        agentId: 'aglit-agle-agent',
        sessionId: 'session-global',
        sourcePath: '/session-assets/sessions/session-global/terminal-assets/proof.ansi',
      });

      expect(result).toMatch(
        /^\/session-assets\/sessions\/session-global\/proofs\/non-image-proof-[a-f0-9]+\.png$/
      );
    } finally {
      await fsPromises.rm(sessionPath, { recursive: true, force: true });
    }
  });
});
