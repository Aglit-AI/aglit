export {};

const fs = require('fs');
const os = require('os');
const path = require('path');

const { FileWriteTool } = require('./file-write-tool');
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
    getSession: jest.fn(id => {
      if (id !== windowId) {
        return null;
      }
      return {
        sessionId: windowId,
        windowId,
        workingDirectory,
        allowedWriteDirectories: ['*'],
      };
    }),
  };
}

describe('FileWriteTool', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-write-tool-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('refuses to overwrite a large file with snippet-sized content by default', async () => {
    const target = path.join(tempDir, 'index.css');
    fs.writeFileSync(target, 'a'.repeat(12 * 1024), 'utf8');

    const tool = new FileWriteTool();
    const result = await tool.execute(
      createTerminalService(tempDir),
      {
        file_path: target,
        content: 'body { color: red; }',
        overwrite: true,
      },
      { agentId: 'agent-test', sessionId: 'session-test' }
    );

    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain('Refusing to overwrite large existing file');
    expect(fs.statSync(target).size).toBe(12 * 1024);
  });

  it('allows intentional destructive full-file replacement when explicitly requested', async () => {
    const target = path.join(tempDir, 'index.css');
    const original = 'a'.repeat(12 * 1024);
    fs.writeFileSync(target, original, 'utf8');

    const tool = new FileWriteTool();
    const result = await tool.execute(
      createTerminalService(tempDir),
      {
        file_path: target,
        content: 'body { color: red; }',
        overwrite: true,
        allow_destructive_overwrite: true,
        expected_current_sha256: textSha256(original),
        expected_current_line_count: textLineCount(original),
      },
      { agentId: 'agent-test', sessionId: 'session-test' }
    );

    expect(result.isError).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('body { color: red; }');
  });

  it('rejects destructive overwrite when the optimistic-concurrency hash is stale', async () => {
    const target = path.join(tempDir, 'index.css');
    const original = 'a'.repeat(12 * 1024);
    fs.writeFileSync(target, original, 'utf8');

    const result = await new FileWriteTool().execute(
      createTerminalService(tempDir),
      {
        file_path: target,
        content: 'body { color: red; }',
        overwrite: true,
        allow_destructive_overwrite: true,
        expected_current_sha256: textSha256('stale content'),
        expected_current_line_count: textLineCount(original),
      },
      { agentId: 'agent-test', sessionId: 'session-test' }
    );

    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain('SHA-256 mismatch');
    expect(fs.readFileSync(target, 'utf8')).toBe(original);
  });
});
