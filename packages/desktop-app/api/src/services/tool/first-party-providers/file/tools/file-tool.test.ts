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
  it('allows mutating actions for codex sessions', async () => {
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
    expect(result).toEqual(delegatedResult);
  });
});
