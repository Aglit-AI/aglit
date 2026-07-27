export {};

const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

const { FileUpdateTool } = require('./file-update-tool');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { textLineCount, textSha256 } = require('../file-mutation-safety');

function createTerminalService(workingDirectory: string) {
  const windowId = 'test-terminal';
  return {
    generateTerminalId: jest.fn(() => windowId),
    getLatestTerminalId: jest.fn(() => windowId),
    getOrCreateSession: jest.fn(async () => ({
      sessionId: windowId,
      windowId,
      workingDirectory,
      allowedWriteDirectories: ['*'],
    })),
    getSession: jest.fn(() => ({
      sessionId: windowId,
      windowId,
      workingDirectory,
      allowedWriteDirectories: ['*'],
    })),
  };
}

describe('FileUpdateTool', () => {
  it('resolves snake_case old/new string replacement args', () => {
    const tool = new FileUpdateTool();
    const resolved = (tool as any).resolveStringReplaceArgs({
      old_string: 'alpha',
      new_string: 'beta',
      replace_all: true,
      expected_replacements: 2,
    });

    expect(resolved).toEqual({
      oldString: 'alpha',
      newString: 'beta',
      replaceAll: true,
      expectedReplacements: 2,
    });
  });

  it('resolves camelCase replacement args', () => {
    const tool = new FileUpdateTool();
    const resolved = (tool as any).resolveStringReplaceArgs({
      oldString: 'alpha',
      newString: 'beta',
      replaceAll: true,
      expectedReplacements: 2,
    });

    expect(resolved).toEqual({
      oldString: 'alpha',
      newString: 'beta',
      replaceAll: true,
      expectedReplacements: 2,
    });
  });

  it('throws when snake_case and camelCase values conflict', () => {
    const tool = new FileUpdateTool();
    expect(() =>
      (tool as any).resolveStringReplaceArgs({
        old_string: 'alpha',
        oldString: 'omega',
      })
    ).toThrow('old_string and oldString both provided with different values.');
  });

  it('counts non-overlapping matches', () => {
    const tool = new FileUpdateTool();
    expect((tool as any).countOccurrences('aaaa', 'aa')).toBe(2);
    expect((tool as any).countOccurrences('abc', 'z')).toBe(0);
  });

  it('rejects selector-free replacement and preserves the complete file', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-update-safety-'));
    const target = path.join(tempDir, 'large.ts');
    const original = Array.from(
      { length: 600 },
      (_, index) => `export const line${index} = ${index};`
    ).join('\n');
    fs.writeFileSync(target, original, 'utf8');

    try {
      const result = await new FileUpdateTool().execute(
        createTerminalService(tempDir),
        { file_path: target, content: 'const fragment = true;' },
        { agentId: 'agent-test', sessionId: 'session-test' }
      );

      expect(result.isError).toBe(true);
      expect(result.content?.[0]?.text).toContain('selector-free update');
      expect(fs.readFileSync(target, 'utf8')).toBe(original);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('allows an intentional full replacement only with snapshot guards', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-update-safety-'));
    const target = path.join(tempDir, 'large.ts');
    const original = 'export const before = true;\n'.repeat(2_000);
    const replacement = 'export const after = true;\n'.repeat(2_000);
    fs.writeFileSync(target, original, 'utf8');

    try {
      const result = await new FileUpdateTool().execute(
        createTerminalService(tempDir),
        {
          file_path: target,
          content: replacement,
          allow_full_file_replacement: true,
          expected_current_sha256: textSha256(original),
          expected_current_line_count: textLineCount(original),
        },
        { agentId: 'agent-test', sessionId: 'session-test' }
      );

      expect(result.isError).toBe(false);
      expect(fs.readFileSync(target, 'utf8')).toBe(replacement);
      expect(
        Buffer.byteLength(result._meta?.assetEvent?.metadata?.snapshotText ?? '', 'utf8')
      ).toBeLessThanOrEqual(8 * 1024);
      expect(result._meta?.assetEvent?.metadata).toEqual(
        expect.objectContaining({
          diffIsPartial: true,
          beforeSha256: textSha256(original),
          afterSha256: textSha256(replacement),
        })
      );
      expect(result._meta?.assetEvent?.metadata.beforeSnapshot).toBeUndefined();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
