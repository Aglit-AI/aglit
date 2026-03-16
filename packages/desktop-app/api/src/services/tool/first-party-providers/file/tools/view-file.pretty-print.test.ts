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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ViewFileTool } from './view-file';

describe('ViewFileTool JSON pretty print', () => {
  it('pretty-prints JSON by default for full-file view', async () => {
    const viewTool = new ViewFileTool();
    const tempPath = path.join(os.tmpdir(), `view-file-pretty-json-${Date.now()}.json`);
    const minifiedJson = '{"name":"aglit","nested":{"count":2,"flags":[true,false]}}';
    fs.writeFileSync(tempPath, minifiedJson, 'utf8');

    const terminalService = {
      getSession: jest.fn().mockReturnValue({
        workingDirectory: os.tmpdir(),
        allowedReadDirectories: ['*'],
      }),
    } as any;

    try {
      const result = await viewTool.execute(terminalService, {
        file_path: tempPath,
        windowId: 'test-window',
      });

      expect(result.isError).toBe(false);
      const text =
        result.content?.[0] && result.content[0].type === 'text' ? result.content[0].text : '';
      expect(text).toContain('\n  "nested": {');
      expect(text).not.toBe(minifiedJson);
    } finally {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    }
  });
});
