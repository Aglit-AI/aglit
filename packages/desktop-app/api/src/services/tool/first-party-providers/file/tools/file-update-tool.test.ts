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
});
