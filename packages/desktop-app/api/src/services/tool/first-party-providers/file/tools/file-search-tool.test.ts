const { ReadableStream: NodeReadableStream } = require('node:stream/web');
const {
  MessageChannel: NodeMessageChannel,
  MessagePort: NodeMessagePort,
} = require('node:worker_threads');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = NodeReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = NodeMessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = NodeMessageChannel;
}

const { FileSearchTool } = require('./file-search-tool');

describe('FileSearchTool', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('disables escape-sequence interpretation when typing search commands', async () => {
    const tool = new FileSearchTool();
    const executeMock = jest
      .spyOn((tool as any).typeTool, 'execute')
      .mockResolvedValue({ content: [], isError: false });

    await (tool as any).runViaTerminalType(
      {} as any,
      "rg --glob '*.ts' 'foo' C:\\Users\\Allen\\Projects\\aglit-ai",
      'terminal-1',
      { sessionId: 'session-1' },
      'File search (ripgrep content)'
    );

    expect(executeMock).toHaveBeenCalledWith(
      {} as any,
      expect.objectContaining({
        submit_command: true,
        interpret_escape_sequences: false,
        windowId: 'terminal-1',
      }),
      { sessionId: 'session-1' }
    );
  });

  it('builds PowerShell content search command with valid scriptblock param placement', () => {
    const tool = new FileSearchTool();
    const built = (tool as any).buildContentSearchCommand(
      { pattern: 'needle', case_sensitive: false, context_lines: 1 },
      'C:\\Users\\Allen\\Projects\\aglit-ai',
      25,
      'powershell'
    );

    expect(built.command).toContain('Start-Job -ScriptBlock { param(');
    expect(built.command).not.toContain('Start-Job -ScriptBlock {; param(');
  });

  it('builds PowerShell file search command with valid scriptblock param placement', () => {
    const tool = new FileSearchTool();
    const built = (tool as any).buildFileSearchCommand(
      { file_pattern: '*.ts', case_sensitive: false },
      'C:\\Users\\Allen\\Projects\\aglit-ai',
      25,
      'powershell'
    );

    expect(built.command).toContain('Start-Job -ScriptBlock { param(');
    expect(built.command).not.toContain('Start-Job -ScriptBlock {; param(');
    expect(built.command).toContain('/coverage-server/');
  });

  it('expands brace patterns for file-name matching', () => {
    const tool = new FileSearchTool();
    const matcher = (tool as any).createFileNameMatcher('*.{jpg,jpeg,png,webp}', false);

    expect(matcher('photo.JPG')).toBe(true);
    expect(matcher('cover.jpeg')).toBe(true);
    expect(matcher('art.png')).toBe(true);
    expect(matcher('clip.webp')).toBe(true);
    expect(matcher('notes.txt')).toBe(false);
  });

  it('filters echoed ripgrep commands from terminal output', () => {
    const tool = new FileSearchTool();
    const command =
      "RIPGREP_CONFIG_PATH= rg --files --glob '*.{jpg,jpeg,png,webp,heic}' --glob '!.git/' '/Users/allen/Pictures'";

    const lines = [command, '/Users/allen/Pictures/vacation/photo-01.jpg', '__AGLIT_RG_STATUS__=0'];

    const filtered = (tool as any).stripTerminalCommandArtifacts(lines, command);

    expect(filtered).toEqual(['/Users/allen/Pictures/vacation/photo-01.jpg']);
  });

  it('treats command-only terminal output as no file matches', () => {
    const tool = new FileSearchTool();
    const command =
      "RIPGREP_CONFIG_PATH= rg --files --glob '*.jpg' --glob '!.git/' '/Users/allen/Pictures'";

    const lines = [command, '__AGLIT_RG_STATUS__=0'];
    const filtered = (tool as any).stripTerminalCommandArtifacts(lines, command);

    expect(filtered).toEqual([]);
  });

  it('filters shell prompt fragments from file-search output', () => {
    const tool = new FileSearchTool();
    const command =
      "RIPGREP_CONFIG_PATH= rg --files --iglob '*linkedin*' '/Users/allen/Projects/aglit-ai'";

    const lines = [command, 'git:(master) ✗', '__AGLIT_RG_STATUS__=0'];
    const filtered = (tool as any).stripTerminalCommandArtifacts(lines, command);

    expect(filtered).toEqual([]);
  });

  it('adds default noisy-directory excludes to sh file-search commands', () => {
    const tool = new FileSearchTool();
    const built = (tool as any).buildFileSearchCommand(
      { file_pattern: '*linkedin*' },
      '/Users/allen/Projects/aglit-ai',
      25,
      'sh'
    );

    expect(built.command).toContain("--iglob '*linkedin*'");
    expect(built.command).toContain("--glob '!**/coverage-server/**'");
    expect(built.command).toContain("--glob '!**/dist/**'");
    expect(built.command).toContain("--glob '!**/node_modules/**'");
  });

  it('keeps sh file-search command case-sensitive only when explicitly requested', () => {
    const tool = new FileSearchTool();
    const built = (tool as any).buildFileSearchCommand(
      { file_pattern: '*linkedin*', case_sensitive: true },
      '/Users/allen/Projects/aglit-ai',
      25,
      'sh'
    );

    expect(built.command).toContain("--glob '*linkedin*'");
    expect(built.command).not.toContain('--iglob');
  });

  it('skips noisy generated directories during filesystem file search', async () => {
    const tool = new FileSearchTool();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-search-tool-'));
    const srcDir = path.join(root, 'src');
    const coverageDir = path.join(root, 'coverage-server');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(coverageDir, { recursive: true });
    const expectedFile = path.join(srcDir, 'linkedin-runtime.ts');
    const ignoredFile = path.join(coverageDir, 'linkedin-runtime.ts');
    fs.writeFileSync(expectedFile, 'ok');
    fs.writeFileSync(ignoredFile, 'ignore');

    try {
      const matcher = (tool as any).createFileNameMatcher('*linkedin*', false);
      const files = await (tool as any).walkFiles(root, matcher, 20, false);
      expect(files).toContain(expectedFile);
      expect(files).not.toContain(ignoredFile);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('skips Aglit app MCP logs during filesystem search', async () => {
    const tool = new FileSearchTool();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-search-tool-'));
    const logsDir = path.join(root, 'Library', 'Application Support', 'Aglit AI', 'logs');
    const srcDir = path.join(root, 'src');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(srcDir, { recursive: true });
    const expectedFile = path.join(srcDir, 'mcp-stdio.ts');
    const ignoredFile = path.join(logsDir, 'mcp-stdio.log');
    fs.writeFileSync(expectedFile, 'ok');
    fs.writeFileSync(ignoredFile, 'ignore');

    try {
      const matcher = (tool as any).createFileNameMatcher('mcp-stdio*', false);
      const files = await (tool as any).walkFiles(root, matcher, 20, false);
      expect(files).toContain(expectedFile);
      expect(files).not.toContain(ignoredFile);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('adds filesize and app-log excludes to content search args', () => {
    const tool = new FileSearchTool();
    const args = (tool as any).buildContentSearchArgs(
      { pattern: 'needle' },
      '/Users/admin/Projects/aglit-ai',
      25
    );

    expect(args).toContain('--max-filesize=2M');
    expect(args).toContain('!**/mcp-stdio.log');
  });

  it('bounds ripgrep traversal at the user home root but not inside a project', () => {
    const tool = new FileSearchTool();
    const home = os.homedir();

    const homeArgs = (tool as any).buildFileSearchArgs({ file_pattern: '*config*' }, home);
    const projectArgs = (tool as any).buildFileSearchArgs(
      { file_pattern: '*config*' },
      path.join(home, 'Projects', 'aglit-ai')
    );

    expect(homeArgs).toContain('--max-depth=6');
    expect(projectArgs).not.toContain('--max-depth=6');
  });

  it('does not mistake a ripgrep timeout for a missing executable', () => {
    const tool = new FileSearchTool();
    const timeoutError = Object.assign(new Error('ripgrep timed out after 8000ms'), {
      timedOut: true,
    });
    const unavailableError = Object.assign(new Error('spawn rg ENOENT'), { code: 'ENOENT' });

    expect((tool as any).isRipgrepUnavailable(timeoutError)).toBe(false);
    expect((tool as any).isRipgrepUnavailable(unavailableError)).toBe(true);
  });

  it('falls back to filesystem file search when terminal preview output is missing', async () => {
    const tool = new FileSearchTool();
    jest.spyOn(tool as any, 'executeFileSearchWithRipgrep').mockResolvedValue(null);

    jest.spyOn(tool as any, 'runViaTerminalType').mockResolvedValue({
      content: [],
      isError: false,
      _meta: {
        terminal: {
          lastOutputPreview: '',
        },
      },
    });

    const filesystemResult = {
      content: [{ type: 'text', text: 'Found 1 file matching "*.png" in /tmp\n\n  /tmp/a.png' }],
      isError: false,
      _meta: { action: 'file_search', searchMode: 'file', executionMode: 'filesystem' },
    };
    const fallbackSpy = jest
      .spyOn(tool as any, 'executeFileSearchWithFilesystem')
      .mockResolvedValue(filesystemResult);

    const result = await (tool as any).executeFileSearch(
      {} as any,
      { file_pattern: '*.png' },
      '/tmp',
      20,
      'session-1',
      'window-1'
    );

    expect(fallbackSpy).toHaveBeenCalledTimes(1);
    expect(result).toBe(filesystemResult);
  });

  it('falls back to filesystem file search when ripgrep reports no matches but output is polluted', async () => {
    const tool = new FileSearchTool();
    jest.spyOn(tool as any, 'executeFileSearchWithRipgrep').mockResolvedValue(null);

    jest.spyOn(tool as any, 'runViaTerminalType').mockResolvedValue({
      content: [],
      isError: false,
      _meta: {
        terminal: {
          lastOutputPreview:
            "➜ repo env PAGER=cat GIT_PAGER=cat LESS=FRX rg --files --iglob '*linkedin*' .\nnot-a-real-path\n__AGLIT_RG_STATUS__=1",
        },
      },
    });

    const filesystemResult = {
      content: [{ type: 'text', text: 'Found 0 files matching "*linkedin*" in /tmp' }],
      isError: false,
      _meta: { action: 'file_search', searchMode: 'file', executionMode: 'filesystem' },
    };
    const fallbackSpy = jest
      .spyOn(tool as any, 'executeFileSearchWithFilesystem')
      .mockResolvedValue(filesystemResult);

    const result = await (tool as any).executeFileSearch(
      {} as any,
      { file_pattern: '*linkedin*' },
      '/tmp',
      20,
      'session-1',
      'window-1'
    );

    expect(fallbackSpy).toHaveBeenCalledTimes(1);
    expect(result).toBe(filesystemResult);
  });

  it('falls back to filesystem file search when terminal preview only contains prompt pollution', async () => {
    const tool = new FileSearchTool();
    jest.spyOn(tool as any, 'executeFileSearchWithRipgrep').mockResolvedValue(null);

    jest.spyOn(tool as any, 'runViaTerminalType').mockResolvedValue({
      content: [],
      isError: false,
      _meta: {
        terminal: {
          lastOutputPreview:
            "RIPGREP_CONFIG_PATH= rg --files --iglob '*linkedin*' '/Users/allen/Projects/aglit-ai'\ngit:(master) ✗",
        },
      },
    });

    const filesystemResult = {
      content: [
        { type: 'text', text: 'Found 1 file matching "*linkedin*" in /tmp\n\n  /tmp/linkedin.ts' },
      ],
      isError: false,
      _meta: { action: 'file_search', searchMode: 'file', executionMode: 'filesystem' },
    };
    const fallbackSpy = jest
      .spyOn(tool as any, 'executeFileSearchWithFilesystem')
      .mockResolvedValue(filesystemResult);

    const result = await (tool as any).executeFileSearch(
      {} as any,
      { file_pattern: '*linkedin*' },
      '/tmp',
      20,
      'session-1',
      'window-1'
    );

    expect(fallbackSpy).toHaveBeenCalledTimes(1);
    expect(result).toBe(filesystemResult);
  });

  it('prefers direct ripgrep file search before terminal fallback', async () => {
    const tool = new FileSearchTool();
    const directResult = {
      content: [
        { type: 'text', text: 'Found 1 file matching "*linkedin*" in /tmp\n\n  /tmp/linkedin.ts' },
      ],
      isError: false,
      _meta: { action: 'file_search', searchMode: 'file', executionMode: 'subprocess' },
    };

    const directSpy = jest
      .spyOn(tool as any, 'executeFileSearchWithRipgrep')
      .mockResolvedValue(directResult);
    const terminalSpy = jest.spyOn(tool as any, 'runViaTerminalType');

    const result = await (tool as any).executeFileSearch(
      {} as any,
      { file_pattern: '*linkedin*' },
      '/tmp',
      20,
      'session-1',
      'window-1'
    );

    expect(directSpy).toHaveBeenCalledTimes(1);
    expect(terminalSpy).not.toHaveBeenCalled();
    expect(result).toBe(directResult);
  });

  it('prefers direct ripgrep content search before terminal fallback', async () => {
    const tool = new FileSearchTool();
    const directResult = {
      content: [
        { type: 'text', text: 'Found 1 match for \"linkedin\" in /tmp\n\n/tmp/file.ts:1:linkedin' },
      ],
      isError: false,
      _meta: { action: 'file_search', searchMode: 'content', executionMode: 'subprocess' },
    };

    const directSpy = jest
      .spyOn(tool as any, 'executeContentSearchWithRipgrep')
      .mockResolvedValue(directResult);
    const terminalSpy = jest.spyOn(tool as any, 'runViaTerminalType');

    const result = await (tool as any).executeContentSearch(
      {} as any,
      { pattern: 'linkedin' },
      '/tmp',
      20,
      'session-1',
      'window-1'
    );

    expect(directSpy).toHaveBeenCalledTimes(1);
    expect(terminalSpy).not.toHaveBeenCalled();
    expect(result).toBe(directResult);
  });

  it('falls back to filesystem content search when ripgrep is unavailable', async () => {
    const tool = new FileSearchTool();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-search-tool-content-'));
    const filePath = path.join(root, 'sample.txt');
    fs.writeFileSync(filePath, 'alpha\nexecute_javascript is present\nomega\n');

    try {
      jest.spyOn(tool as any, 'executeContentSearchWithRipgrep').mockResolvedValue(null);
      const terminalSpy = jest.spyOn(tool as any, 'runViaTerminalType');

      const result = await (tool as any).executeContentSearch(
        {} as any,
        { pattern: 'execute_javascript', context_lines: 0 },
        root,
        20,
        'session-1',
        'window-1'
      );

      expect(terminalSpy).not.toHaveBeenCalled();
      expect(result.isError).toBe(false);
      expect((result.content?.[0] as any)?.text).toContain(
        'Found 1 match for "execute_javascript"'
      );
      expect((result.content?.[0] as any)?.text).toContain(
        `${filePath}:2:execute_javascript is present`
      );
      expect(result._meta?.executionMode).toBe('filesystem');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns a no-match filesystem content result when ripgrep is unavailable and nothing matches', async () => {
    const tool = new FileSearchTool();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-search-tool-content-empty-'));
    fs.writeFileSync(path.join(root, 'sample.txt'), 'alpha\nbeta\n');

    try {
      jest.spyOn(tool as any, 'executeContentSearchWithRipgrep').mockResolvedValue(null);
      const terminalSpy = jest.spyOn(tool as any, 'runViaTerminalType');

      const result = await (tool as any).executeContentSearch(
        {} as any,
        { pattern: 'execute_javascript', context_lines: 0 },
        root,
        20,
        'session-1',
        'window-1'
      );

      expect(terminalSpy).not.toHaveBeenCalled();
      expect(result.isError).toBe(false);
      expect((result.content?.[0] as any)?.text).toContain(
        'No matches found for pattern "execute_javascript"'
      );
      expect(result._meta?.executionMode).toBe('filesystem');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('paginates filesystem path results without silently dropping continuation', async () => {
    const tool = new FileSearchTool();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-search-pagination-'));
    for (let index = 0; index < 6; index += 1) {
      fs.writeFileSync(path.join(root, `page-${index}.txt`), `file ${index}\n`);
    }

    try {
      const result = await (tool as any).executeFileSearchWithFilesystem(
        { file_pattern: '*.txt', offset: 2 },
        root,
        2,
        'session-1',
        'window-1'
      );

      expect(result.isError).toBe(false);
      expect(result._meta?.continuation).toEqual({
        offset: 2,
        limit: 2,
        returned: 2,
        hasMore: true,
        nextOffset: 4,
        outputTruncated: false,
      });
      expect(result._meta?.files).toHaveLength(2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('paginates bounded filesystem content results and skips oversized files', async () => {
    const tool = new FileSearchTool();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'content-search-pagination-'));
    fs.writeFileSync(path.join(root, 'matches.txt'), 'needle-1\nneedle-2\nneedle-3\nneedle-4\n');
    const oversized = path.join(root, 'oversized.txt');
    fs.closeSync(fs.openSync(oversized, 'w'));
    fs.truncateSync(oversized, 2 * 1024 * 1024 + 1);

    try {
      const result = await (tool as any).executeContentSearchWithFilesystem(
        { pattern: 'needle', offset: 1, context_lines: 0 },
        root,
        2,
        'session-1',
        'window-1'
      );

      expect(result.isError).toBe(false);
      expect(result._meta?.continuation).toEqual({
        offset: 1,
        limit: 2,
        returned: 2,
        hasMore: true,
        nextOffset: 3,
        outputTruncated: false,
      });
      expect(result.metadata?.matches).toContain('needle-2');
      expect(result.metadata?.matches).toContain('needle-3');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports subprocess output caps as continuation instead of a fake match', async () => {
    const tool = new FileSearchTool();
    jest.spyOn(tool as any, 'runRipgrep').mockResolvedValue({
      stdout: '/tmp/a.txt:1:needle\n/tmp/b.txt:1:needle',
      stderr: '',
      exitCode: 0,
      command: 'rg needle /tmp',
      outputTruncated: true,
      bytesCaptured: 42,
    });

    const result = await (tool as any).executeContentSearchWithRipgrep(
      { pattern: 'needle', context_lines: 0 },
      '/tmp',
      2,
      'session-1',
      'window-1'
    );

    expect(result._meta?.continuation).toEqual({
      offset: 0,
      limit: 2,
      returned: 2,
      hasMore: true,
      nextOffset: 2,
      outputTruncated: true,
      bytesCaptured: 42,
    });
    expect((result.content[0] as any).text).not.toContain(
      'Output truncated after search result cap'
    );
  });
});
