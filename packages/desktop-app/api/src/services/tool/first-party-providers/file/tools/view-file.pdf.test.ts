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

describe('ViewFileTool PDF extraction', () => {
  it('extracts embedded text from a PDF file', async () => {
    const viewTool = new ViewFileTool();
    const expectedText = 'Hello PDF extraction test';
    const fixturePath = path.resolve(__dirname, 'fixtures', 'sample-text.pdf');
    const tempPdfPath = path.join(os.tmpdir(), `view-file-pdf-${Date.now()}.pdf`);

    fs.copyFileSync(fixturePath, tempPdfPath);

    const terminalService = {
      getSession: jest.fn().mockReturnValue({
        workingDirectory: os.tmpdir(),
        allowedReadDirectories: ['*'],
      }),
    } as any;

    try {
      const result = await viewTool.execute(terminalService, {
        file_path: tempPdfPath,
        windowId: 'test-window',
      });

      if (result.isError) {
        const details =
          result.content
            ?.map(item => (item.type === 'text' ? item.text : JSON.stringify(item)))
            .join('\n') || 'Unknown error';
        throw new Error(`ViewFileTool returned error: ${details}`);
      }

      expect(result.isError).toBe(false);
      expect(result.content[0]?.type).toBe('text');
      expect((result.content[0] as any)?.text).toContain(expectedText);
      expect((result._meta as any)?.isPdf).toBe(true);
      expect((result._meta as any)?.pageCount).toBeGreaterThanOrEqual(1);
    } finally {
      if (fs.existsSync(tempPdfPath)) {
        fs.unlinkSync(tempPdfPath);
      }
    }
  });
});
