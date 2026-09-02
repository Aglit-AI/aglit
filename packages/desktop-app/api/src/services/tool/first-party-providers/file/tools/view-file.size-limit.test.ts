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

describe('ViewFileTool bounded text pages', () => {
  const terminalService = {
    getSession: jest.fn().mockReturnValue({
      workingDirectory: os.tmpdir(),
      allowedReadDirectories: ['*'],
    }),
  } as any;

  it('rejects an oversized single line without returning partial content', async () => {
    const viewTool = new ViewFileTool();
    const tempPath = path.join(os.tmpdir(), `view-file-too-large-${Date.now()}.txt`);

    // Create sparse file just over 100MB without writing huge in-memory buffers.
    fs.closeSync(fs.openSync(tempPath, 'w'));
    fs.truncateSync(tempPath, 100 * 1024 * 1024 + 1);

    try {
      const result = await viewTool.execute(terminalService, {
        file_path: tempPath,
        windowId: 'test-window',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]?.type).toBe('text');
      expect((result.content[0] as any)?.text).toContain('text view byte limit');
      expect((result.content[0] as any)?.text).toContain('single oversized line');
    } finally {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    }
  });

  it('returns a bounded line page with explicit continuation and I/O metadata', async () => {
    const viewTool = new ViewFileTool();
    const tempPath = path.join(os.tmpdir(), `view-file-page-${Date.now()}.txt`);
    const fd = fs.openSync(tempPath, 'w');
    try {
      for (let line = 1; line <= 20_000; line += 1) {
        fs.writeSync(fd, `line-${line.toString().padStart(5, '0')}-${'x'.repeat(500)}\n`);
      }
    } finally {
      fs.closeSync(fd);
    }

    try {
      const result = await viewTool.execute(terminalService, {
        file_path: tempPath,
        windowId: 'test-window',
        start_line: 101,
        max_lines: 25,
      });

      expect(result.isError).toBe(false);
      const text = (result.content[0] as any)?.text as string;
      expect(text.split('\n')).toHaveLength(25);
      expect(text).toContain('line-00101-');
      expect(text).toContain('line-00125-');
      expect(result._meta?.continuation).toEqual(
        expect.objectContaining({
          isPartial: true,
          hasMore: true,
          startLine: 101,
          endLine: 125,
          nextStartLine: 126,
          maxLines: 25,
          maxBytes: 2 * 1024 * 1024,
        })
      );
      expect(result._meta?.continuation.bytesRead).toBeLessThan(fs.statSync(tempPath).size);
      expect(result._meta?.continuation.bytesReturned).toBe(Buffer.byteLength(text, 'utf8'));
    } finally {
      fs.unlinkSync(tempPath);
    }
  });

  it('rejects ambiguous end_line and max_lines selectors', async () => {
    const viewTool = new ViewFileTool();
    const tempPath = path.join(os.tmpdir(), `view-file-ambiguous-${Date.now()}.txt`);
    fs.writeFileSync(tempPath, 'one\ntwo\n', 'utf8');
    try {
      const result = await viewTool.execute(terminalService, {
        file_path: tempPath,
        windowId: 'test-window',
        end_line: 1,
        max_lines: 1,
      });
      expect(result.isError).toBe(true);
      expect((result.content[0] as any)?.text).toContain(
        'Provide either end_line or max_lines, not both.'
      );
    } finally {
      fs.unlinkSync(tempPath);
    }
  });

  it('returns MCP-compatible resource links for image previews', async () => {
    const viewTool = new ViewFileTool();
    const tempPath = path.join(os.tmpdir(), `view-file-image-${Date.now()}.png`);
    fs.writeFileSync(
      tempPath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=',
        'base64'
      )
    );

    try {
      const result = await viewTool.execute(terminalService, {
        file_path: tempPath,
        windowId: 'test-window',
      });

      expect(result.isError).toBe(false);
      expect(result.content.map(item => item.type)).toEqual(['text', 'resource_link']);
      expect(result.content[1]).toEqual(
        expect.objectContaining({
          type: 'resource_link',
          uri: tempPath,
          name: path.basename(tempPath),
          mimeType: 'image/png',
          _meta: expect.objectContaining({
            filePath: tempPath,
            isImage: true,
            is3DModel: false,
          }),
        })
      );
    } finally {
      fs.unlinkSync(tempPath);
    }
  });
});
