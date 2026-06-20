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

describe('FileTool', () => {
  it('normalizes `path` to `file_path` for write actions', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const writeExecute = jest
      .spyOn((tool as any).writeTool, 'execute')
      .mockResolvedValue(delegatedResult);

    const result = await tool.execute(
      {} as any,
      { action: 'write', path: 'README.md', content: 'test' },
      { provider: 'codex' } as any
    );

    expect(writeExecute).toHaveBeenCalledTimes(1);
    const delegatedArgs = writeExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_path).toBe('README.md');
    expect(delegatedArgs?.path).toBe('README.md');
    expect(result).toEqual(delegatedResult);
  });

  it('normalizes `path` and `terminalId` for view actions', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const viewExecute = jest
      .spyOn((tool as any).viewTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      { action: 'view', path: 'docs/readme.md', terminalId: 'term-123' },
      { provider: 'codex' } as any
    );

    expect(viewExecute).toHaveBeenCalledTimes(1);
    const delegatedArgs = viewExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_path).toBe('docs/readme.md');
    expect(delegatedArgs?.windowId).toBe('term-123');
  });

  it('forces remote file-facing actions not to open in the IDE', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const viewExecute = jest
      .spyOn((tool as any).viewTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute({} as any, { action: 'view', path: 'docs/readme.md' }, {
      provider: 'codex',
      isRemoteSession: true,
    } as any);

    expect(viewExecute).toHaveBeenCalledTimes(1);
    expect(viewExecute.mock.calls[0]?.[1]?.open_in_ide).toBe(false);
  });

  it('forces remote mutating file actions not to open in the IDE', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const updateExecute = jest
      .spyOn((tool as any).updateTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      {
        action: 'update',
        path: 'src/file.ts',
        old_string: 'old value',
        new_string: 'new value',
      },
      { provider: 'codex', isRemoteSession: true } as any
    );

    expect(updateExecute).toHaveBeenCalledTimes(1);
    expect(updateExecute.mock.calls[0]?.[1]?.open_in_ide).toBe(false);
  });

  it('forces managed runtime file actions not to open in the IDE', async () => {
    const originalManagedRuntime = process.env.AGLIT_MANAGED_RUNTIME;
    process.env.AGLIT_MANAGED_RUNTIME = '1';

    try {
      const tool = new FileTool();
      const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
      const updateExecute = jest
        .spyOn((tool as any).updateTool, 'execute')
        .mockResolvedValue(delegatedResult);

      await tool.execute(
        {} as any,
        {
          action: 'update',
          path: 'src/file.ts',
          old_string: 'old value',
          new_string: 'new value',
          open_in_ide: true,
        },
        { provider: 'codex' } as any
      );

      expect(updateExecute).toHaveBeenCalledTimes(1);
      expect(updateExecute.mock.calls[0]?.[1]?.open_in_ide).toBe(false);
    } finally {
      if (originalManagedRuntime === undefined) {
        delete process.env.AGLIT_MANAGED_RUNTIME;
      } else {
        process.env.AGLIT_MANAGED_RUNTIME = originalManagedRuntime;
      }
    }
  });

  it('defaults local mutating file actions to open in the IDE', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const updateExecute = jest
      .spyOn((tool as any).updateTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      {
        action: 'update',
        path: 'src/file.ts',
        old_string: 'old value',
        new_string: 'new value',
      },
      { provider: 'codex' } as any
    );

    expect(updateExecute).toHaveBeenCalledTimes(1);
    expect(updateExecute.mock.calls[0]?.[1]?.open_in_ide).toBe(true);
  });

  it('does not default local view actions to open in the IDE', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const viewExecute = jest
      .spyOn((tool as any).viewTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute({} as any, { action: 'view', path: 'docs/readme.md' }, {
      provider: 'codex',
    } as any);

    expect(viewExecute).toHaveBeenCalledTimes(1);
    expect(viewExecute.mock.calls[0]?.[1]?.open_in_ide).toBeUndefined();
  });

  it('respects explicit remote open_in_ide opt-out', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const openExecute = jest
      .spyOn((tool as any).openTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      { action: 'open', file_path: 'docs/readme.md', open_in_ide: false },
      { provider: 'codex', isRemoteSession: true } as any
    );

    expect(openExecute).toHaveBeenCalledTimes(1);
    expect(openExecute.mock.calls[0]?.[1]?.open_in_ide).toBe(false);
  });

  it('forces explicit remote open_in_ide opt-in off', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const openExecute = jest
      .spyOn((tool as any).openTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      { action: 'open', file_path: 'docs/readme.md', open_in_ide: true },
      { provider: 'codex', isRemoteSession: true } as any
    );

    expect(openExecute).toHaveBeenCalledTimes(1);
    expect(openExecute.mock.calls[0]?.[1]?.open_in_ide).toBe(false);
  });

  it('maps `new_string` to `content` for update actions', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const updateExecute = jest
      .spyOn((tool as any).updateTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      {
        action: 'update',
        path: 'src/file.ts',
        old_string: 'old value',
        new_string: 'new value',
      },
      { provider: 'codex' } as any
    );

    expect(updateExecute).toHaveBeenCalledTimes(1);
    const delegatedArgs = updateExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_path).toBe('src/file.ts');
    expect(delegatedArgs?.content).toBe('new value');
    expect(delegatedArgs?.old_string).toBe('old value');
  });

  it('supports `read` as an alias for `view`', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const viewExecute = jest
      .spyOn((tool as any).viewTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      { action: 'read', path: 'docs/readme.md', terminalId: 'term-123' },
      { provider: 'codex' } as any
    );

    expect(viewExecute).toHaveBeenCalledTimes(1);
    const delegatedArgs = viewExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_path).toBe('docs/readme.md');
    expect(delegatedArgs?.windowId).toBe('term-123');
  });

  it('supports `edit` as an alias for `update` with camelCase payload fields', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const updateExecute = jest
      .spyOn((tool as any).updateTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      {
        action: 'edit',
        path: 'src/file.ts',
        oldString: 'old value',
        newString: 'new value',
        replaceAll: true,
        expectedReplacements: 2,
      },
      { provider: 'codex' } as any
    );

    expect(updateExecute).toHaveBeenCalledTimes(1);
    const delegatedArgs = updateExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_path).toBe('src/file.ts');
    expect(delegatedArgs?.old_string).toBe('old value');
    expect(delegatedArgs?.new_string).toBe('new value');
    expect(delegatedArgs?.replace_all).toBe(true);
    expect(delegatedArgs?.expected_replacements).toBe(2);
    expect(delegatedArgs?.content).toBe('new value');
  });

  it('normalizes preview args for update actions', () => {
    const tool = new FileTool();
    const previewSpy = jest
      .spyOn((tool as any).updateTool, 'getToolPreview')
      .mockReturnValue({ previewDiff: 'diff' });

    const preview = tool.getToolPreview(
      {} as any,
      {
        action: 'edit',
        path: 'src/file.ts',
        oldString: 'old value',
        newString: 'new value',
        terminalId: 'term-123',
      },
      'session-1'
    );

    expect(preview).toEqual({ previewDiff: 'diff' });
    expect(previewSpy).toHaveBeenCalledTimes(1);
    const delegatedArgs = previewSpy.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_path).toBe('src/file.ts');
    expect(delegatedArgs?.old_string).toBe('old value');
    expect(delegatedArgs?.new_string).toBe('new value');
    expect(delegatedArgs?.windowId).toBe('term-123');
  });

  it('routes `search_paths` to file search with file_pattern', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const searchExecute = jest
      .spyOn((tool as any).searchTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute(
      {} as any,
      { action: 'search_paths', file_pattern: '*linkedin*', terminalId: 'term-123' },
      { provider: 'codex' } as any
    );

    expect(searchExecute).toHaveBeenCalledTimes(1);
    const delegatedArgs = searchExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_pattern).toBe('*linkedin*');
    expect(delegatedArgs?.windowId).toBe('term-123');
  });

  it('normalizes `pattern` into `file_pattern` for `search_paths`', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const searchExecute = jest
      .spyOn((tool as any).searchTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute({} as any, { action: 'search_paths', pattern: '*linkedin*' }, {
      provider: 'codex',
    } as any);

    const delegatedArgs = searchExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.file_pattern).toBe('*linkedin*');
  });

  it('normalizes `query` into `pattern` for `search_content`', async () => {
    const tool = new FileTool();
    const delegatedResult = { content: [{ type: 'text', text: 'ok' }], isError: false };
    const searchExecute = jest
      .spyOn((tool as any).searchTool, 'execute')
      .mockResolvedValue(delegatedResult);

    await tool.execute({} as any, { action: 'search_content', query: 'linkedin oauth' }, {
      provider: 'codex',
    } as any);

    const delegatedArgs = searchExecute.mock.calls[0]?.[1];
    expect(delegatedArgs?.pattern).toBe('linkedin oauth');
  });
});
