import { execFile } from 'child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { resolveProofMedia } from './proof-media-service';

jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('../../utils/path-manager', () => ({
  PathManager: {
    getFfmpegBinaryPath: () => '/fake/ffmpeg',
    getUserDataPath: () => '/tmp/aglit-proof-media-user-data',
  },
}));
jest.mock('./proof-image-quality', () => ({
  cropProofImage: jest.fn(),
  isEffectivelyBlackProofImage: jest.fn().mockResolvedValue(false),
}));

describe('resolveProofMedia', () => {
  const agentId = 'agent-1';
  const sessionId = 'session-1';
  let sessionPath: string;

  beforeEach(async () => {
    sessionPath = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'proof-media-'));
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await fs.promises.rm(sessionPath, { recursive: true, force: true });
  });

  it('uses an image proof directly as the notification thumbnail', async () => {
    const imagePath = path.join(sessionPath, 'proofs', 'result.png');
    await fs.promises.mkdir(path.dirname(imagePath), { recursive: true });
    await fs.promises.writeFile(imagePath, Buffer.from('png'));

    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: sessionPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/proofs/result.png`,
    });

    expect(result.proof).toEqual(
      expect.objectContaining({
        kind: 'image',
        mimeType: 'image/png',
        assetPath: imagePath,
        thumbnailPath: imagePath,
        thumbnailAssetUri: `/session-assets/${agentId}/${sessionId}/proofs/result.png`,
      })
    );
  });

  it('extracts a video frame for image-only notification transports', async () => {
    const videoPath = path.join(sessionPath, 'recordings', 'proof.mov');
    await fs.promises.mkdir(path.dirname(videoPath), { recursive: true });
    await fs.promises.writeFile(videoPath, Buffer.from('video'));
    (execFile as unknown as jest.Mock).mockImplementation(
      (
        _binary: string,
        args: string[],
        _options: unknown,
        callback: (error: Error | null) => void
      ) => {
        fs.writeFileSync(args.at(-1)!, Buffer.from('png-frame'));
        callback(null);
      }
    );

    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: sessionPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/recordings/proof.mov`,
    });

    expect(result.proof).toEqual(
      expect.objectContaining({
        kind: 'video',
        mimeType: 'video/quicktime',
        assetUri: `/session-assets/${agentId}/${sessionId}/recordings/proof.mov`,
        thumbnailAssetUri: expect.stringMatching(
          new RegExp(`^/session-assets/${agentId}/${sessionId}/proofs/video-proof-frame-`)
        ),
      })
    );
    expect(execFile).toHaveBeenCalledWith(
      '/fake/ffmpeg',
      expect.arrayContaining(['-i', videoPath, '-frames:v', '1']),
      { timeout: 10_000 },
      expect.any(Function)
    );
  });

  it('creates an image notification card for audio proof', async () => {
    const audioPath = path.join(sessionPath, 'audio', 'proof.wav');
    await fs.promises.mkdir(path.dirname(audioPath), { recursive: true });
    await fs.promises.writeFile(audioPath, Buffer.from('audio'));

    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: sessionPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/audio/proof.wav`,
    });

    expect(result.proof).toEqual(
      expect.objectContaining({
        kind: 'audio',
        mimeType: 'audio/wav',
        assetUri: `/session-assets/${agentId}/${sessionId}/audio/proof.wav`,
        thumbnailAssetUri: expect.stringMatching(
          new RegExp(`^/session-assets/${agentId}/${sessionId}/proofs/non-image-proof-`)
        ),
      })
    );
  });

  it('preserves agent scope when a legacy asset resolves from shared session storage', async () => {
    const sharedSessionPath = path.join(
      '/tmp/aglit-proof-media-user-data',
      'sessions',
      sessionId
    );
    const ansiPath = path.join(sharedSessionPath, 'terminal-assets', 'proof.ansi');
    await fs.promises.mkdir(path.dirname(ansiPath), { recursive: true });
    await fs.promises.writeFile(ansiPath, '16 of 16 tests passing');

    try {
      const result = await resolveProofMedia({
        agentId,
        sessionId,
        agentSessionPath: sessionPath,
        assetUri: `/session-assets/${agentId}/${sessionId}/terminal-assets/proof.ansi`,
      });

      expect(result.proof).toEqual(
        expect.objectContaining({
          assetUri: `/session-assets/${agentId}/${sessionId}/terminal-assets/proof.ansi`,
          thumbnailAssetUri: expect.stringMatching(
            new RegExp(`^/session-assets/${agentId}/${sessionId}/proofs/non-image-proof-`)
          ),
        })
      );
    } finally {
      await fs.promises.rm(sharedSessionPath, { recursive: true, force: true });
    }
  });

  it('rejects assets outside the active session', async () => {
    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: sessionPath,
      assetUri: `/session-assets/${agentId}/another-session/proof.png`,
    });

    expect(result).toEqual({ error: 'The proof asset is missing or outside this agent session.' });
  });
});
