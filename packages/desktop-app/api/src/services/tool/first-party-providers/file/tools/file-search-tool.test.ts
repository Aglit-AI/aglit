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

const { FileSearchTool } = require('./file-search-tool');

describe('FileSearchTool', () => {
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

  it('falls back to filesystem file search when terminal preview output is missing', async () => {
    const tool = new FileSearchTool();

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
});
