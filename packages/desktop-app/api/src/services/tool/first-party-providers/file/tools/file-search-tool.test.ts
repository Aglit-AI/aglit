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
});
