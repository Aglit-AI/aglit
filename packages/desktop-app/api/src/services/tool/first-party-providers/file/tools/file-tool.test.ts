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

const { FileTool } = require('./file-tool');

describe('FileTool canonical dispatch', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('routes canonical view arguments unchanged', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const execute = jest
      .spyOn((tool as any).viewTool, 'execute')
      .mockResolvedValue(delegatedResult);

    const result = await tool.execute(
      {} as any,
      { action: 'view', file_path: 'docs/readme.md', start_line: 10, max_lines: 20 },
      { provider: 'codex' } as any
    );

    expect(result).toBe(delegatedResult);
    expect(execute).toHaveBeenCalledWith(
      {} as any,
      expect.objectContaining({
        action: 'view',
        file_path: 'docs/readme.md',
        start_line: 10,
        max_lines: 20,
      }),
      { provider: 'codex' }
    );
  });

  it.each([
    ['removed image analysis', { action: 'image_analyze', file_path: 'image.png' }],
    ['ambiguous search', { action: 'search', pattern: 'needle' }],
    ['read alias', { action: 'read', file_path: 'README.md' }],
    ['edit alias', { action: 'edit', file_path: 'README.md', old_string: 'a', new_string: 'b' }],
    ['uppercase action', { action: 'VIEW', file_path: 'README.md' }],
    ['path alias', { action: 'view', path: 'README.md' }],
    [
      'camelCase alias',
      { action: 'update', file_path: 'README.md', oldString: 'a', newString: 'b' },
    ],
    ['wrong action field', { action: 'view', file_path: 'README.md', offset: 10 }],
  ])('rejects %s before delegated I/O', async (_label, args) => {
    const tool = new FileTool();
    const viewExecute = jest.spyOn((tool as any).viewTool, 'execute');
    const updateExecute = jest.spyOn((tool as any).updateTool, 'execute');

    const result = await tool.execute({} as any, args, { provider: 'codex' } as any);

    expect(result.isError).toBe(true);
    expect(viewExecute).not.toHaveBeenCalled();
    expect(updateExecute).not.toHaveBeenCalled();
  });

  it('routes canonical update fields and disables IDE opening remotely', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const execute = jest
      .spyOn((tool as any).updateTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      {
        action: 'update',
        file_path: 'src/file.ts',
        old_string: 'old value',
        new_string: 'new value',
        replace_all: true,
        expected_replacements: 2,
      },
      { provider: 'codex', isRemoteSession: true } as any
    );

    expect(execute.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        file_path: 'src/file.ts',
        old_string: 'old value',
        new_string: 'new value',
        replace_all: true,
        expected_replacements: 2,
        open_in_ide: false,
      })
    );
  });

  it('does not produce previews for aliases or unknown fields', () => {
    const tool = new FileTool();
    const preview = jest.fn();
    (tool as any).viewTool.getToolPreview = preview;

    expect(tool.getToolPreview({} as any, { action: 'read', file_path: 'README.md' })).toBeNull();
    expect(
      tool.getToolPreview({} as any, {
        action: 'view',
        file_path: 'README.md',
        unexpected: true,
      })
    ).toBeNull();
    expect(preview).not.toHaveBeenCalled();
  });

  it('routes canonical search actions', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const execute = jest
      .spyOn((tool as any).searchTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      { action: 'search_paths', file_pattern: '*.ts', offset: 20, max_results: 10 },
      { provider: 'codex' } as any
    );

    expect(execute.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        action: 'search_paths',
        file_pattern: '*.ts',
        offset: 20,
        max_results: 10,
      })
    );
  });
});
