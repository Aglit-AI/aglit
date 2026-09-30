import { closeApprovalNotificationCaptureBrowser } from '../../../agent/approval-notification-preview';
afterAll(closeApprovalNotificationCaptureBrowser);
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import {
  createTerminalSnapshotProofImage,
  terminalSnapshotLines,
  ensureFileProofImage,
  getNonImagePreviewLines,
} from './terminal-proof-image-service';

jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), execFile: jest.fn() }));
jest.mock('../../../../utils/path-manager', () => ({
  PathManager: {
    getFfmpegBinaryPath: () => '/fake/ffmpeg',
    getUserDataPath: () => '/tmp/aglit-user-data',
  },
}));

describe('terminal proof image service', () => {
  it('keeps the end of a long accepted-output line visible instead of abbreviating its proof', () => {
    const statement =
      'Keep one simple loop: assign an outcome, wait, check the employee progress, audit the result, and give concrete feedback until the acceptance evidence is complete.';
    const lines = terminalSnapshotLines(
      'earlier irrelevant output\n' + statement + '\nverified end',
      2
    );
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.slice(0, -1).join('')).toBe(statement);
    expect(lines.at(-1)).toBe('verified end');
    expect(lines.join('')).not.toContain('earlier irrelevant output');
  });

  it('rejects oversized proof rather than silently losing evidence', () => {
    expect(() => terminalSnapshotLines('x'.repeat(100000), 1)).toThrow('Request fewer lines');
  });

  it('keeps a patch attachment intact while bounding its notification preview', async () => {
    const directory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-patch-preview-'));
    const source = path.join(directory, 'review.patch');
    const patch = Array.from({ length: 14 }, (_, index) => `+${index}: ${'a'.repeat(240)}`).join(
      '\n'
    );
    try {
      await fsPromises.writeFile(source, patch);
      const lines = await getNonImagePreviewLines(source);
      expect(lines).toHaveLength(10);
      expect(lines[0]).toMatch(/^\+0: a+…$/);
      expect(lines.every(line => line.length <= 161)).toBe(true);
      expect(await fsPromises.readFile(source, 'utf-8')).toBe(patch);
    } finally {
      await fsPromises.rm(directory, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('extracts an agent-scoped still frame when proof is a video', async () => {
    const sessionPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-video-proof-'));
    const sourcePath = path.join(sessionPath, 'recordings', 'proof.mp4');
    await fsPromises.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsPromises.writeFile(sourcePath, Buffer.from('video'));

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

    try {
      const result = await ensureFileProofImage({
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
      const result = await ensureFileProofImage({
        sessionPath,
        agentId: 'aglit-agle-agent',
        sessionId: 'session-global',
        sourcePath: '/session-assets/sessions/session-global/terminal-assets/proof.ansi',
      });

      expect(result).toMatch(
        /^\/session-assets\/sessions\/session-global\/proofs\/file-preview-[a-f0-9]+\.png$/
      );
    } finally {
      await fsPromises.rm(sessionPath, { recursive: true, force: true });
    }
  });

  it('creates an immutable agent-scoped terminal snapshot for explicit proof', async () => {
    const sessionPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-terminal-proof-'));
    try {
      const result = await createTerminalSnapshotProofImage({
        sessionPath,
        agentId: 'aglit-agle-agent',
        sessionId: 'session-terminal',
        windowId: 'terminal-1',
        executionId: 'snapshot-exec-1',
        content: 'old line\nCPU reduced from 90% to 12%\nvalidation passed',
        lastLines: 2,
        title: 'CPU reduction proof',
      });

      expect(result.sessionAssetUri).toBe(
        '/session-assets/aglit-agle-agent/session-terminal/proofs/terminal-snapshot-snapshot-exec-1.png'
      );
      expect(result.lineCount).toBe(2);
      await expect(fsPromises.stat(result.localPath)).resolves.toMatchObject({
        size: expect.any(Number),
      });
    } finally {
      await fsPromises.rm(sessionPath, { recursive: true, force: true });
    }
  });
});
