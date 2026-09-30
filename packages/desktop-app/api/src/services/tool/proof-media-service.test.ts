import { execFile } from 'child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';

import { closeApprovalNotificationCaptureBrowser } from '../agent/approval-notification-preview';
import { resolveProofMedia } from './proof-media-service';

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFile: jest.fn(),
}));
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

  afterAll(async () => {
    await closeApprovalNotificationCaptureBrowser();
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

  it('preserves audio attachments without fabricating visual proof', async () => {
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
      })
    );
    expect(result.proof?.thumbnailAssetUri).toBeUndefined();
  });

  it('uses the shared Files text preview as the notification thumbnail', async () => {
    const proofPath = process.env.AGLIT_FILE_PROOF_DIR ?? sessionPath;
    const textPath = path.join(proofPath, 'files', 'review.txt');
    await fs.promises.mkdir(path.dirname(textPath), { recursive: true });
    await fs.promises.writeFile(
      textPath,
      'Review summary\nName: Sample Applicant\nStatus: Ready to submit'
    );

    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: proofPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/files/review.txt`,
    });

    expect(result.error).toBeUndefined();
    expect(result.proof).toEqual(
      expect.objectContaining({
        kind: 'file',
        assetPath: textPath,
        thumbnailAssetUri: expect.stringMatching(
          new RegExp(`^/session-assets/${agentId}/${sessionId}/proofs/file-preview-`)
        ),
      })
    );
    const metadata = await sharp(result.proof!.thumbnailPath).metadata();
    expect(metadata).toMatchObject({ width: 780, format: 'png' });
  }, 30_000);

  it('previews the actual patch content even when its attachment MIME is opaque', async () => {
    const patchPath = path.join(sessionPath, 'proofs', 'files', 'review.patch');
    await fs.promises.mkdir(path.dirname(patchPath), { recursive: true });
    await fs.promises.writeFile(
      patchPath,
      'diff --git a/original.ts b/original.ts\n+const auditedPatch = true;\n'
    );

    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: sessionPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/proofs/files/review.patch`,
      mimeType: 'application/octet-stream',
    });

    expect(result.error).toBeUndefined();
    expect(result.proof).toEqual(
      expect.objectContaining({
        kind: 'file',
        assetPath: patchPath,
        thumbnailAssetUri: expect.stringContaining('/proofs/file-preview-'),
      })
    );
    expect((await sharp(result.proof!.thumbnailPath).metadata()).format).toBe('png');
    console.info('Inspected patch proof image:', result.proof!.thumbnailPath);
  }, 30_000);

  it('keeps opaque attachments without inventing a thumbnail', async () => {
    const filePath = path.join(sessionPath, 'files', 'payload.bin');
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, Buffer.from([0, 1, 2]));
    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: sessionPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/files/payload.bin`,
    });
    expect(result.proof?.assetPath).toBe(filePath);
    expect(result.proof?.thumbnailAssetUri).toBeUndefined();
  });

  it('captures a wrapped Files preview for an inspected log proof', async () => {
    const proofPath = process.env.AGLIT_FILE_PROOF_DIR ?? sessionPath;
    const sourceLog = process.env.AGLIT_REAL_NOTIFICATION_LOG;
    const fileName = sourceLog ? path.basename(sourceLog) : 'notification-delivery.log';
    const logPath = path.join(proofPath, 'files', fileName);
    await fs.promises.mkdir(path.dirname(logPath), { recursive: true });
    if (sourceLog) {
      await fs.promises.copyFile(sourceLog, logPath);
    } else {
      await fs.promises.writeFile(
        logPath,
        `Completed todo notification media:\nassetUri: /session-assets/agent-test/session-test/proofs/files/${'x'.repeat(95)}\nimageUrl: /session-assets/agent-test/session-test/proofs/file-preview.png\n${Array.from({ length: 12 }, (_, index) => `Result ${index + 1}`).join('\n')}`
      );
    }

    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: proofPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/files/${fileName}`,
    });

    expect(result.error).toBeUndefined();
    expect(result.proof).toEqual(
      expect.objectContaining({
        kind: 'file',
        assetPath: logPath,
        thumbnailAssetUri: expect.stringMatching(/\/proofs\/file-preview-/),
      })
    );
    const metadata = await sharp(result.proof!.thumbnailPath).metadata();
    expect(metadata).toMatchObject({ width: 780, format: 'png' });
    console.info('Inspected log proof image:', result.proof!.thumbnailPath);
  }, 30_000);

  it('preserves agent scope when a legacy asset resolves from shared session storage', async () => {
    const sharedSessionPath = path.join('/tmp/aglit-proof-media-user-data', 'sessions', sessionId);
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
            new RegExp(`^/session-assets/${agentId}/${sessionId}/proofs/file-preview-`)
          ),
        })
      );
    } finally {
      await fs.promises.rm(sharedSessionPath, { recursive: true, force: true });
    }
  });

  it('rejects source code as completion proof even with an image MIME hint', async () => {
    const sourcePath = path.join(sessionPath, 'files', 'app-startup-paths.ts');
    await fs.promises.mkdir(path.dirname(sourcePath), { recursive: true });
    await fs.promises.writeFile(sourcePath, 'export const route = "/chat";');

    const result = await resolveProofMedia({
      agentId,
      sessionId,
      agentSessionPath: sessionPath,
      assetUri: `/session-assets/${agentId}/${sessionId}/files/app-startup-paths.ts`,
      mimeType: 'image/png',
    });

    expect(result.proof).toBeUndefined();
    expect(result.error).toContain('source code file does not demonstrate the outcome');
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
