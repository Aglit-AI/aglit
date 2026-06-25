import 'reflect-metadata';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { FilePatchTool } = require('./file-patch-tool');

function createTerminalService(workingDirectory: string) {
  const windowId = 'test-terminal';
  return {
    generateTerminalId: jest.fn(() => windowId),
    getLatestTerminalId: jest.fn(() => windowId),
    getOrCreateSession: jest.fn(async () => ({
      sessionId: windowId,
      windowId,
      workingDirectory,
      allowedReadDirectories: ['*'],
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
        allowedReadDirectories: ['*'],
        allowedWriteDirectories: ['*'],
      };
    }),
  };
}

describe('FilePatchTool', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-patch-tool-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('applies a representative CSS add patch without echoing raw patch text', async () => {
    const tool = new FilePatchTool();
    const patch = [
      '*** Begin Patch',
      '*** Add File: styles.css',
      '+body {',
      '+  color: black;',
      '+}',
      '*** End Patch',
    ].join('\n');

    const result = await tool.execute(createTerminalService(tempDir), { patch });

    expect(result.isError).toBe(false);
    expect(fs.readFileSync(path.join(tempDir, 'styles.css'), 'utf8')).toBe(
      'body {\n  color: black;\n}'
    );
    expect(result._meta?.patchPreview).toContain('add styles.css');
    expect(result._meta?.patchSizeBytes).toBeGreaterThan(0);
    expect(JSON.stringify(result._meta)).not.toContain('*** Begin Patch');
  });

  it('applies a representative TypeScript update and exposes compact preview metadata', async () => {
    fs.writeFileSync(path.join(tempDir, 'sample.ts'), 'export const value = 1;\n', 'utf8');
    const tool = new FilePatchTool();
    const patch = [
      '*** Begin Patch',
      '*** Update File: sample.ts',
      '@@',
      '-export const value = 1;',
      '+export const value = 2;',
      '*** End Patch',
    ].join('\n');

    const preview = tool.getToolPreview(createTerminalService(tempDir), {
      patch,
      windowId: 'test-terminal',
    });
    const result = await tool.execute(createTerminalService(tempDir), {
      patch,
      windowId: 'test-terminal',
    });

    expect(result.isError).toBe(false);
    expect(fs.readFileSync(path.join(tempDir, 'sample.ts'), 'utf8')).toBe(
      'export const value = 2;\n'
    );
    expect(preview?.previewDiff).toContain('update sample.ts');
    expect(preview?.previewDiff).toContain('+1/-1');
    expect(preview?.previewDiff).not.toContain('export const value = 2');
  });

  it('leaves existing files untouched when a hunk fails to match', async () => {
    const target = path.join(tempDir, 'sample.ts');
    fs.writeFileSync(target, 'export const value = 1;\n', 'utf8');
    const tool = new FilePatchTool();
    const patch = [
      '*** Begin Patch',
      '*** Update File: sample.ts',
      '@@',
      '-export const missing = 1;',
      '+export const value = 2;',
      '*** End Patch',
    ].join('\n');

    const result = await tool.execute(createTerminalService(tempDir), {
      patch,
      windowId: 'test-terminal',
    });

    expect(result.isError).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('export const value = 1;\n');
    expect(JSON.stringify(result._meta)).not.toContain('export const value = 2');
  });
});

export {};
