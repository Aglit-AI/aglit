import { LLMActionTool } from '../../src/tools/llm-action-tool';
import { TerminalService } from '../../src/services/core/terminal-service';
import { FileStorageManager } from '../../src/services/core/file-storage-manager';
import path from 'path';
import os from 'os';

// Mock node-pty to avoid version conflicts while testing terminal logic
jest.mock('node-pty', () => ({
  spawn: jest.fn(() => ({
    onData: jest.fn((callback) => {
      setTimeout(() => {
        callback('🔍 Starting CLAUDE Analysis...\n');
        callback('Scanning Downloads folder...\n');
        callback('Found recent files: file1.pdf, file2.zip, file3.dmg, file4.txt, file5.jpg\n');
        callback('Analysis complete!\n');
      }, 100);
      return { dispose: jest.fn() };
    }),
    onExit: jest.fn((callback) => {
      setTimeout(() => {
        callback({ exitCode: 0, signal: undefined });
      }, 2000);
      return { dispose: jest.fn() };
    }),
    kill: jest.fn()
  }))
}));

describe('Downloads Analysis Test', () => {
  let llmActionTool: LLMActionTool;

  beforeAll(() => {
    const storageManager = new FileStorageManager();
    const terminalService = new TerminalService(storageManager);
    llmActionTool = new LLMActionTool(terminalService);
  });

  it('should analyze downloads folder for 5 most recent files', async () => {
    const downloadsPath = path.join(os.homedir(), 'Downloads');

    console.log('🧪 Testing downloads folder analysis...');
    console.log('📂 Downloads path:', downloadsPath);

    const result = await llmActionTool.executeLLMAction({
      prompt: 'What are the 5 most recent files in this downloads folder? Show their names, sizes, and modification dates.',
      provider: 'claude',
      workingDirectory: downloadsPath,
      headless: false, // Opens persistent terminal
      timeoutMs: 30000
    });

    console.log('✅ Downloads analysis completed');
    console.log('📊 Result:', {
      isError: result.isError,
      hasContent: result.content && result.content.length > 0
    });

    // Verify result structure
    expect(result).toBeDefined();
    expect(result.content).toBeDefined();
    expect(Array.isArray(result.content)).toBe(true);
    expect(result.isError).toBe(false);

  }, 45000);
});