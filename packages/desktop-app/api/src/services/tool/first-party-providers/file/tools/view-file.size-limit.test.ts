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

describe('ViewFileTool size limit', () => {
  it('rejects files larger than 100MB', async () => {
    const viewTool = new ViewFileTool();
    const tempPath = path.join(os.tmpdir(), `view-file-too-large-${Date.now()}.txt`);

    // Create sparse file just over 100MB without writing huge in-memory buffers.
    fs.closeSync(fs.openSync(tempPath, 'w'));
    fs.truncateSync(tempPath, 100 * 1024 * 1024 + 1);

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

      expect(result.isError).toBe(true);
      expect(result.content[0]?.type).toBe('text');
      expect((result.content[0] as any)?.text).toContain('File too large to return');
      expect((result.content[0] as any)?.text).toContain('100.00 MB');
    } finally {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    }
  });
});
