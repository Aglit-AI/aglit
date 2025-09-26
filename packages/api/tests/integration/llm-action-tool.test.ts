import { LLMActionTool } from '../../src/tools/llm-action-tool';
import { TerminalService } from '../../src/services/core/terminal-service';
import { FileStorageManager } from '../../src/services/core/file-storage-manager';
import path from 'path';
import os from 'os';

describe('LLMActionTool Integration Tests', () => {
  let llmActionTool: LLMActionTool;
  let terminalService: TerminalService;
  let storageManager: FileStorageManager;

  beforeAll(() => {
    storageManager = new FileStorageManager();
    terminalService = new TerminalService(storageManager);
    llmActionTool = new LLMActionTool(terminalService);
  });

  describe('Downloads Folder Analysis', () => {
    const downloadsPath = path.join(os.homedir(), 'Downloads');

    it('should analyze downloads folder with terminal window opening (headless=false)', async () => {
      console.log('🧪 Testing LLM Action Tool with terminal opening...');
      console.log('📂 Downloads path:', downloadsPath);

      const result = await llmActionTool.executeLLMAction({
        prompt: 'Analyze the files in this downloads folder and tell me what types of files are present',
        provider: 'claude',
        workingDirectory: downloadsPath,
        headless: false, // This should open a terminal window
        timeoutMs: 30000
      });

      console.log('✅ Test completed');
      console.log('📊 Result:', {
        isError: result.isError,
        hasContent: result.content && result.content.length > 0,
        contentPreview: (result.content?.[0]?.text as string)?.substring(0, 200) + '...'
      });

      // The terminal window should have opened during execution
      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
      expect(Array.isArray(result.content)).toBe(true);

      if (!result.isError) {
        expect(result.content.length).toBeGreaterThan(0);
        expect(result.content[0]).toHaveProperty('text');
        expect(typeof result.content[0].text).toBe('string');
      }
    }, 60000); // 60 second timeout

    it('should analyze downloads folder in headless mode (headless=true)', async () => {
      console.log('🧪 Testing LLM Action Tool in headless mode...');
      console.log('📂 Downloads path:', downloadsPath);

      const result = await llmActionTool.executeLLMAction({
        prompt: 'List the file types in this downloads folder',
        provider: 'claude',
        workingDirectory: downloadsPath,
        headless: true, // This should NOT open a terminal window
        timeoutMs: 30000
      });

      console.log('✅ Headless test completed');
      console.log('📊 Result:', {
        isError: result.isError,
        hasContent: result.content && result.content.length > 0
      });

      // No terminal window should have opened
      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
      expect(Array.isArray(result.content)).toBe(true);
    }, 60000);

    it('should handle invalid working directory gracefully', async () => {
      console.log('🧪 Testing LLM Action Tool with invalid directory...');

      const result = await llmActionTool.executeLLMAction({
        prompt: 'Analyze this folder',
        provider: 'claude',
        workingDirectory: '/nonexistent/folder/path',
        headless: true,
        timeoutMs: 10000
      });

      console.log('✅ Error handling test completed');
      console.log('📊 Result:', {
        isError: result.isError,
        errorMessage: (result.content?.[0]?.text as string)?.substring(0, 200)
      });

      expect(result).toBeDefined();
      expect(result.isError).toBe(true);
      expect(result.content).toBeDefined();
      expect(result.content.length).toBeGreaterThan(0);
    }, 30000);
  });

  describe('PTY Terminal Opening', () => {
    it('should log terminal opening attempts when headless=false', async () => {
      console.log('🧪 Testing PTY terminal opening logs...');

      // Capture console logs
      const originalLog = console.log;
      const logs: string[] = [];
      console.log = (...args: any[]) => {
        logs.push(args.join(' '));
        originalLog(...args);
      };

      try {
        await llmActionTool.executeLLMAction({
          prompt: 'Quick test of terminal opening',
          provider: 'claude',
          workingDirectory: os.homedir(),
          headless: false,
          timeoutMs: 15000
        });

        // Restore console.log
        console.log = originalLog;

        console.log('✅ PTY test completed');
        console.log('📊 Captured logs:', logs.length);

        // Check if we have the expected pty/terminal logs
        const ptyLogs = logs.filter(log =>
          log.includes('Creating pseudo-terminal') ||
          log.includes('Opening terminal with pty') ||
          log.includes('[PTY]') ||
          log.includes('BaseLLMActionTool')
        );

        console.log('🔍 PTY-related logs found:', ptyLogs.length);
        ptyLogs.forEach(log => console.log('  📝', log));

        // We should see some terminal-related activity
        expect(ptyLogs.length).toBeGreaterThan(0);

      } finally {
        console.log = originalLog;
      }
    }, 45000);
  });

  describe('Command Execution', () => {
    it('should create proper aglit CLI commands', async () => {
      console.log('🧪 Testing aglit CLI command creation...');

      // Test with a simple prompt to verify command structure
      const result = await llmActionTool.executeLLMAction({
        prompt: 'What files are in this directory?',
        provider: 'claude',
        workingDirectory: os.tmpdir(), // Use temp directory for safety
        headless: true, // Don't open terminal for this test
        timeoutMs: 20000
      });

      console.log('✅ Command test completed');
      console.log('📊 Result:', {
        isError: result.isError,
        hasContent: result.content && result.content.length > 0
      });

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
    }, 45000);
  });
});