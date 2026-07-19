export {};

const fs = require('fs');
const os = require('os');
const path = require('path');

const { FileRevertTool } = require('./file-revert-tool');
const { textSha256 } = require('../file-mutation-safety');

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

describe('FileRevertTool mutation safety', () => {
  it('rejects a snippet-sized destructive revert and preserves the file', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-revert-safety-'));
    const target = path.join(tempDir, 'large.ts');
    const original = Array.from(
      { length: 600 },
      (_, index) => `export const line${index} = ${index};`
    ).join('\n');
    fs.writeFileSync(target, original, 'utf8');

    try {
      const result = await new FileRevertTool().execute(
        createTerminalService(tempDir),
        { file_path: target, target_content: 'const fragment = true;' },
        { agentId: 'agent-test', sessionId: 'session-test' }
      );

      expect(result.isError).toBe(true);
      expect(result.content?.[0]?.text).toContain('Refusing revert');
      expect(fs.readFileSync(target, 'utf8')).toBe(original);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('permits an explicit destructive revert with current and target hashes', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-revert-safety-'));
    const target = path.join(tempDir, 'large.ts');
    const original = Array.from(
      { length: 600 },
      (_, index) => `export const line${index} = ${index};`
    ).join('\n');
    const selectedVersion = 'export const restored = true;\n';
    fs.writeFileSync(target, original, 'utf8');

    try {
      const result = await new FileRevertTool().execute(
        createTerminalService(tempDir),
        {
          file_path: target,
          target_content: selectedVersion,
          target_event_id: 'complete-version-event',
          allow_destructive_revert: true,
          expected_current_sha256: textSha256(original),
          target_sha256: textSha256(selectedVersion),
        },
        { agentId: 'agent-test', sessionId: 'session-test' }
      );

      expect(result.isError).toBe(false);
      expect(fs.readFileSync(target, 'utf8')).toBe(selectedVersion);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
