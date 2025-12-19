import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it, jest } from '@jest/globals';
import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import { container } from 'tsyringe';

// Mock the container.resolve before importing the tool
jest.mock('tsyringe', () => {
  const mockBrowserService = {
    executeJavaScript: jest.fn(),
  };

  return {
    container: {
      resolve: jest.fn(() => mockBrowserService),
    },
  };
});

import { DesktopSelectFileTool } from '../../../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/select-file';

describe('DesktopSelectFileTool', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  let tempDir: string;
  let tempFile: string;
  let mockBrowserService: any;

  beforeAll(async () => {
    Object.defineProperty(process, 'platform', {
      value: 'darwin',
    });
  });

  afterAll(() => {
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
    }
  });

  beforeEach(async () => {
    // Get the mock browser service from the container mock
    mockBrowserService = (container.resolve as jest.Mock)();
    mockBrowserService.executeJavaScript.mockClear();

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'select-file-tool-'));
    tempFile = path.join(tempDir, 'upload.txt');
    await fs.writeFile(tempFile, 'test file contents');
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('validates that filePath is required', async () => {
    const tool = new DesktopSelectFileTool();

    const result = await tool.execute({
      windowId: 'test-window',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]).toHaveProperty('text');
    expect((result.content[0] as any).text.toLowerCase()).toContain('filepath');
  });

  it('validates that windowId is required', async () => {
    const tool = new DesktopSelectFileTool();

    const result = await tool.execute({
      filePath: tempFile,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]).toHaveProperty('text');
    expect((result.content[0] as any).text.toLowerCase()).toContain('windowid');
  });

  it('validates that filePath must be absolute', async () => {
    const tool = new DesktopSelectFileTool();

    const result = await tool.execute({
      filePath: 'relative/path/file.txt',
      windowId: 'test-window',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]).toHaveProperty('text');
    expect((result.content[0] as any).text.toLowerCase()).toContain('absolute');
  });

  it('returns error when file does not exist', async () => {
    const tool = new DesktopSelectFileTool();

    const result = await tool.execute({
      filePath: '/nonexistent/path/file.txt',
      windowId: 'test-window',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]).toHaveProperty('text');
    expect((result.content[0] as any).text.toLowerCase()).toContain('not found');
  });

  it('executes JavaScript with correct parameters when file exists', async () => {
    const tool = new DesktopSelectFileTool();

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
      },
      { agentId: 'test-agent' }
    );

    expect(result.isError).toBe(false);
    expect(mockBrowserService.executeJavaScript).toHaveBeenCalledWith(
      'test-window-123',
      expect.stringContaining('DataTransfer')
    );

    // Verify the JavaScript contains the file data
    const jsCode = mockBrowserService.executeJavaScript.mock.calls[0][1];
    expect(jsCode).toContain('input[type="file"]');
    expect(jsCode).toContain('upload.txt');
  });

  it('uses custom selector when provided', async () => {
    const tool = new DesktopSelectFileTool();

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
      },
      { agentId: 'test-agent' }
    );

    const jsCode = mockBrowserService.executeJavaScript.mock.calls[0][1];
    expect(jsCode).toContain('#custom-file-input');
  });

  it('handles JavaScript execution failure', async () => {
    const tool = new DesktopSelectFileTool();

    mockBrowserService.executeJavaScript.mockResolvedValue({
      success: false,
      error: 'Browser connection failed',
    });

    const result = await tool.execute(
      {
        filePath: tempFile,
        windowId: 'test-window',
      },
      { agentId: 'test-agent' }
    );

    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('JavaScript execution failed');
  });

  it('handles file input not found error from browser', async () => {
    const tool = new DesktopSelectFileTool();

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
      },
      { agentId: 'test-agent' }
    );

    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('not found');
  });

  it('returns success message with file details', async () => {
    const tool = new DesktopSelectFileTool();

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
      },
      { agentId: 'test-agent' }
    );

    expect(result.isError).toBe(false);
    const text = (result.content[0] as any).text;
    expect(text).toContain('File set successfully');
    expect(text).toContain('upload.txt');
    expect(text).toContain('18');
    expect(text).toContain('text/plain');
  });
});
