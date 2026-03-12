import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import { ReadableStream, WritableStream, TransformStream } from 'stream/web';
import { MessagePort, MessageChannel } from 'worker_threads';

let BrowserSelectFileTool: typeof import('./select-file').BrowserSelectFileTool;

jest.mock('mime', () => ({
  __esModule: true,
  default: {
    getType: () => 'text/plain',
  },
}));

describe('BrowserSelectFileTool', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  let tempDir: string;
  let tempFile: string;
  let mockBrowserService: any;

  beforeAll(() => {
    if (typeof (globalThis as any).ReadableStream === 'undefined') {
      (globalThis as any).ReadableStream = ReadableStream;
    }
    if (typeof (globalThis as any).WritableStream === 'undefined') {
      (globalThis as any).WritableStream = WritableStream;
    }
    if (typeof (globalThis as any).TransformStream === 'undefined') {
      (globalThis as any).TransformStream = TransformStream;
    }
    if (typeof (globalThis as any).MessagePort === 'undefined') {
      (globalThis as any).MessagePort = MessagePort;
    }
    if (typeof (globalThis as any).MessageChannel === 'undefined') {
      (globalThis as any).MessageChannel = MessageChannel;
    }

    Object.defineProperty(process, 'platform', {
      value: 'darwin',
    });

    jest.isolateModules(() => {
      BrowserSelectFileTool = require('./select-file').BrowserSelectFileTool;
    });
  });

  afterAll(() => {
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
    }
  });

  beforeEach(async () => {
    mockBrowserService = {
      setFileInputFiles: jest.fn().mockResolvedValue({
        success: false,
        backend: 'playwright',
        extensionAttempted: false,
        error: 'set_file_input_failed: no matching input in active frame',
      }),
      executeJavaScript: jest.fn(),
    };

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'select-file-tool-'));
    tempFile = path.join(tempDir, 'upload.txt');
    await fs.writeFile(tempFile, 'test file contents');
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('validates that filePath is required', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    await expect(
      tool.execute({
        windowId: 'test-window',
        agentId: 'test-agent',
      })
    ).rejects.toThrow();
  });

  it('validates that windowId is required', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    await expect(
      tool.execute({
        filePath: tempFile,
        agentId: 'test-agent',
      })
    ).rejects.toThrow('Browser ID is required');
  });

  it('allows tab-only targeting by deriving a synthetic browser id', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);
    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: JSON.stringify({
        success: true,
        fileName: 'upload.txt',
        fileSize: 18,
        fileType: 'text/plain',
      }),
    });

    const result = await tool.execute({
      filePath: tempFile,
      tabId: 644937837,
      agentId: 'test-agent',
    });

    expect(result.isError).toBe(false);
    expect(mockBrowserService.setFileInputFiles).toHaveBeenCalledWith(
      'tab-644937837',
      'input[type="file"]',
      [tempFile],
      { tabId: 644937837 }
    );
  });

  it('validates that filePath must be absolute', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    const result = await tool.execute({
      filePath: 'relative/path/file.txt',
      windowId: 'test-window',
      agentId: 'test-agent',
    });
    const content = result.content as Array<{ text: string }>;

    expect(result.isError).toBe(true);
    expect(content?.[0]).toHaveProperty('text');
    expect(content?.[0]?.text.toLowerCase()).toContain('not found');
  });

  it('returns error when file does not exist', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    const result = await tool.execute({
      filePath: '/nonexistent/path/file.txt',
      windowId: 'test-window',
      agentId: 'test-agent',
    });
    const content = result.content as Array<{ text: string }>;

    expect(result.isError).toBe(true);
    expect(content?.[0]).toHaveProperty('text');
    expect(content?.[0]?.text.toLowerCase()).toContain('not found');
  });

  it('executes JavaScript with correct parameters when file exists', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    // Mock successful JavaScript execution
    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: JSON.stringify({
        success: true,
        fileName: 'upload.txt',
        fileSize: 18,
        fileType: 'text/plain',
      }),
    });

    const result = await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window-123',
        selector: 'input[type="file"]',
        agentId: 'test-agent',
      },
      { id: 'ctx-1', agentId: 'test-agent' }
    );

    expect(result.isError).toBe(false);
    expect(mockBrowserService.setFileInputFiles).toHaveBeenCalledWith(
      'test-window-123',
      'input[type="file"]',
      [tempFile],
      { tabId: undefined }
    );
    expect(mockBrowserService.executeJavaScript).toHaveBeenCalled();

    // Verify the JavaScript contains the file data
    const jsCode = mockBrowserService.executeJavaScript.mock.calls[0][1];
    expect(jsCode).toContain('input[type');
    expect(jsCode).toContain('upload.txt');
  });

  it('returns path-based success without JS fallback when setFileInputFiles succeeds', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);
    mockBrowserService.setFileInputFiles.mockResolvedValue({
      success: true,
      backend: 'extension',
      extensionAttempted: true,
    });

    const result = await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window-123',
        selector: 'input[type="file"]',
        agentId: 'test-agent',
      },
      { id: 'ctx-path-success', agentId: 'test-agent' }
    );
    const content = result.content as Array<{ text: string }>;

    expect(result.isError).toBe(false);
    expect(content?.[0]?.text).toContain('Backend: extension');
    expect(mockBrowserService.executeJavaScript).not.toHaveBeenCalled();
  });

  it('returns extension error when extension path upload fails', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);
    mockBrowserService.setFileInputFiles.mockResolvedValue({
      success: false,
      backend: 'extension',
      extensionAttempted: true,
      error: 'cdp_set_file_input_failed: Not allowed',
    });
    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: JSON.stringify({
        success: true,
        fileName: 'upload.txt',
        fileSize: 18,
        fileType: 'text/plain',
      }),
    });

    const result = await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window',
        agentId: 'test-agent',
      },
      { id: 'ctx-extension-fallback', agentId: 'test-agent' }
    );

    const content = result.content as Array<{ text: string }>;
    expect(result.isError).toBe(true);
    expect(content?.[0]?.text).toContain('Path-based file upload failed via Chrome extension');
    expect(mockBrowserService.executeJavaScript).not.toHaveBeenCalled();
  });

  it('returns error when path upload fails and file is too large for JS fallback', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);
    const largeFile = path.join(tempDir, 'large-upload.bin');
    await fs.writeFile(largeFile, Buffer.alloc(300 * 1024, 1));
    mockBrowserService.setFileInputFiles.mockResolvedValue({
      success: false,
      backend: 'playwright',
      extensionAttempted: false,
      error: 'set_file_input_failed: no matching input in active frame',
    });

    const result = await tool.execute(
      {
        filePath: largeFile,
        windowId: 'test-window',
        agentId: 'test-agent',
      },
      { id: 'ctx-large-file', agentId: 'test-agent' }
    );
    const content = result.content as Array<{ text: string }>;

    expect(result.isError).toBe(true);
    expect(content?.[0]?.text).toContain('JS fallback is disabled for files larger than');
    expect(mockBrowserService.executeJavaScript).not.toHaveBeenCalled();
  });

  it('uses custom selector when provided', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: JSON.stringify({
        success: true,
        fileName: 'upload.txt',
        fileSize: 18,
        fileType: 'text/plain',
      }),
    });

    await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window',
        selector: '#custom-file-input',
        agentId: 'test-agent',
      },
      { id: 'ctx-2', agentId: 'test-agent' }
    );

    const jsCode = mockBrowserService.executeJavaScript.mock.calls[0][1];
    expect(jsCode).toContain('#custom-file-input');
  });

  it('handles JavaScript execution failure', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: false,
      error: 'Browser connection failed',
    });

    const result = await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window',
        agentId: 'test-agent',
      },
      { id: 'ctx-3', agentId: 'test-agent' }
    );
    const content = result.content as Array<{ text: string }>;

    expect(result.isError).toBe(true);
    expect(content?.[0]?.text).toContain('JavaScript execution failed');
  });

  it('handles file input not found error from browser', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: JSON.stringify({
        success: false,
        error: 'File input not found with selector: #missing-input',
      }),
    });

    const result = await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window',
        selector: '#missing-input',
        agentId: 'test-agent',
      },
      { id: 'ctx-4', agentId: 'test-agent' }
    );
    const content = result.content as Array<{ text: string }>;

    expect(result.isError).toBe(true);
    expect(content?.[0]?.text).toContain('not found');
  });

  it('returns success message with file details', async () => {
    const tool = new BrowserSelectFileTool(mockBrowserService as any);

    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: JSON.stringify({
        success: true,
        fileName: 'upload.txt',
        fileSize: 18,
        fileType: 'text/plain',
      }),
    });

    const result = await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window',
        agentId: 'test-agent',
      },
      { id: 'ctx-5', agentId: 'test-agent' }
    );
    const content = result.content as Array<{ text: string }>;

    expect(result.isError).toBe(false);
    const text = content?.[0]?.text ?? '';
    expect(text).toContain('File set successfully');
    expect(text).toContain('upload.txt');
    expect(text).toContain('18');
    expect(text).toContain('text/plain');
  });
});
