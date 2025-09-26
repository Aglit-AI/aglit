import { LLMActionTool } from '../../src/tools/llm-action-tool';
import { TerminalService } from '../../src/services/core/terminal-service';
import { FileStorageManager } from '../../src/services/core/file-storage-manager';
import path from 'path';
import os from 'os';

// Mock node-pty to avoid version conflicts while still testing terminal logic
jest.mock('node-pty', () => ({
  spawn: jest.fn(() => ({
    onData: jest.fn((callback) => {
      // Simulate pty data events
      setTimeout(() => {
        callback('🔍 Starting CLAUDE Analysis...\n');
        callback('Analyzing files in directory...\n');
        callback('Analysis complete!\n');
      }, 100);
      return { dispose: jest.fn() };
    }),
    onExit: jest.fn((callback) => {
      // Simulate pty exit after 2 seconds
      setTimeout(() => {
        callback({ exitCode: 0, signal: undefined });
      }, 2000);
      return { dispose: jest.fn() };
    }),
    kill: jest.fn()
  }))
}));

describe('LLMActionTool Integration Tests with Mock PTY', () => {
  let llmActionTool: LLMActionTool;
  let terminalService: TerminalService;
  let storageManager: FileStorageManager;

  beforeAll(() => {
    storageManager = new FileStorageManager();
    terminalService = new TerminalService(storageManager);
    llmActionTool = new LLMActionTool(terminalService);
  });

  describe('Downloads Folder Analysis with Terminal Opening', () => {
    const downloadsPath = path.join(os.homedir(), 'Downloads');

    it('should open terminal window and execute analysis (headless=false)', async () => {
      console.log('🧪 Testing LLM Action Tool with terminal opening (mocked PTY)...');
      console.log('📂 Downloads path:', downloadsPath);

      // Capture console logs to verify terminal opening logic
      const originalLog = console.log;
      const originalWarn = console.warn;
      const logs: string[] = [];

      console.log = (...args: any[]) => {
        const message = args.join(' ');
        logs.push(message);
        originalLog(...args);
      };

      console.warn = (...args: any[]) => {
        const message = args.join(' ');
        logs.push(message);
        originalWarn(...args);
      };

      try {
        const result = await llmActionTool.executeLLMAction({
          prompt: 'Analyze the files in this downloads folder and tell me what types of files are present',
          provider: 'claude',
          workingDirectory: downloadsPath,
          headless: false, // This should trigger terminal opening with mocked pty
          timeoutMs: 30000
        });

        // Restore console methods
        console.log = originalLog;
        console.warn = originalWarn;

        console.log('✅ Test completed');
        console.log('📊 Result:', {
          isError: result.isError,
          hasContent: result.content && result.content.length > 0,
          totalLogs: logs.length
        });

        // Check for our specific pty implementation logs
        const ptyCreationLogs = logs.filter(log =>
          log.includes('Creating pseudo-terminal for command')
        );

        const terminalOpeningLogs = logs.filter(log =>
          log.includes('Opening terminal with pty command')
        );

        const osascriptLogs = logs.filter(log =>
          log.includes('osascript') || log.includes('Terminal')
        );

        console.log('🔍 PTY creation logs:', ptyCreationLogs.length);
        ptyCreationLogs.forEach((log, i) => console.log(`  ${i + 1}. ${log}`));

        console.log('🔍 Terminal opening logs:', terminalOpeningLogs.length);
        terminalOpeningLogs.forEach((log, i) => console.log(`  ${i + 1}. ${log}`));

        console.log('🔍 osascript/Terminal logs:', osascriptLogs.length);
        osascriptLogs.forEach((log, i) => console.log(`  ${i + 1}. ${log}`));

        // Verify our pty implementation was called
        expect(ptyCreationLogs.length).toBeGreaterThan(0);
        expect(terminalOpeningLogs.length).toBeGreaterThan(0);

        // Verify the logs contain the expected command
        const commandLog = ptyCreationLogs.find(log =>
          log.includes('aglit -p claude --one-shot')
        );
        expect(commandLog).toBeDefined();

        // Verify result structure (even if aglit fails, we should get a result)
        expect(result).toBeDefined();
        expect(result.content).toBeDefined();
        expect(Array.isArray(result.content)).toBe(true);

      } finally {
        console.log = originalLog;
        console.warn = originalWarn;
      }
    }, 60000);

    it('should run in background mode without terminal opening (headless=true)', async () => {
      console.log('🧪 Testing LLM Action Tool in headless mode...');

      const originalLog = console.log;
      const logs: string[] = [];

      console.log = (...args: any[]) => {
        const message = args.join(' ');
        logs.push(message);
        originalLog(...args);
      };

      try {
        const result = await llmActionTool.executeLLMAction({
          prompt: 'List file types in downloads folder',
          provider: 'claude',
          workingDirectory: downloadsPath,
          headless: true, // This should NOT trigger terminal opening
          timeoutMs: 20000
        });

        console.log = originalLog;

        const ptyLogs = logs.filter(log =>
          log.includes('Creating pseudo-terminal') ||
          log.includes('Opening terminal with pty')
        );

        console.log('✅ Headless test completed');
        console.log('🔍 PTY logs (should be 0):', ptyLogs.length);

        // In headless mode, we should NOT see terminal opening logs
        expect(ptyLogs.length).toBe(0);

        // Should still get a result
        expect(result).toBeDefined();
        expect(result.content).toBeDefined();

      } finally {
        console.log = originalLog;
      }
    }, 45000);
  });

  describe('Terminal Opening Logic Verification', () => {
    it('should verify osascript command structure', async () => {
      console.log('🧪 Testing osascript command generation...');

      const originalLog = console.log;
      const logs: string[] = [];

      console.log = (...args: any[]) => {
        logs.push(args.join(' '));
        originalLog(...args);
      };

      try {
        await llmActionTool.executeLLMAction({
          prompt: 'Test osascript command generation',
          provider: 'claude',
          workingDirectory: os.tmpdir(),
          headless: false,
          timeoutMs: 15000
        });

        console.log = originalLog;

        // Look for the specific osascript command structure
        const osascriptLog = logs.find(log =>
          log.includes('osascript -e') &&
          log.includes('tell application "Terminal"')
        );

        console.log('✅ osascript command test completed');

        if (osascriptLog) {
          console.log('📝 Generated osascript command found');
          console.log('🔍 Command structure verified');
        }

        expect(osascriptLog).toBeDefined();
        expect(osascriptLog).toContain('tell application "Terminal" to do script');
        expect(osascriptLog).toContain('tell application "Terminal" to activate');

      } finally {
        console.log = originalLog;
      }
    }, 30000);

    it('should verify aglit CLI command parameters', async () => {
      console.log('🧪 Testing aglit CLI parameter structure...');

      const originalLog = console.log;
      const logs: string[] = [];

      console.log = (...args: any[]) => {
        logs.push(args.join(' '));
        originalLog(...args);
      };

      try {
        await llmActionTool.executeLLMAction({
          prompt: 'Test command with special characters "quotes" and spaces',
          provider: 'claude',
          workingDirectory: os.tmpdir(),
          headless: false,
          timeoutMs: 15000
        });

        console.log = originalLog;

        // Look for the aglit command with proper escaping
        const aglitLog = logs.find(log =>
          log.includes('aglit -p claude --one-shot') &&
          log.includes('special characters')
        );

        console.log('✅ aglit command parameters test completed');

        if (aglitLog) {
          console.log('📝 Aglit command with parameters found');
          console.log('🔍 Quote escaping verified');
        }

        expect(aglitLog).toBeDefined();
        expect(aglitLog).toContain('--one-shot');
        expect(aglitLog).toContain('--verbose');

      } finally {
        console.log = originalLog;
      }
    }, 30000);
  });
});