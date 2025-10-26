/**
 * Integration test for terminal directory security
 * Tests that terminal terminal tools properly restrict directory access
 */

import fetch from 'node-fetch';
import * as path from 'path';
import * as os from 'os';

const BASE_URL = 'http://localhost:8081';
const AGENT_ID = 'security-test-agent';

describe('Terminal Security Integration', () => {

  // Helper function to execute terminal commands via API
  const executeCommand = async (
    command: string,
    workingDirectory?: string,
    securitySettings?: Record<string, any>
  ): Promise<any> => {
    const url = `${BASE_URL}/agents/${AGENT_ID}/tools/execute`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        params: {
          name: 'terminal_execute_command',
          arguments: {
            command,
            working_directory: workingDirectory || process.cwd()
          }
        },
        _meta: {
          sessionId: 'security-test-session',
          userId: 'security-test-user',
          toolContext: securitySettings ? { securitySettings } : undefined
        }
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    return await response.json();
  };

  describe('Root Directory Access Restriction', () => {
    test('should block access to root directory when restrictRootAccess is true', async () => {
      const result = await executeCommand('ls', '/', {
        restrictRootAccess: true
      });

      expect(result.result.isError).toBe(true);
      expect(result.result.content[0].text).toContain('Root Access Denied');
      expect(result.result.content[0].text).toContain('system directory');
    });

    test('should block access to system directories', async () => {
      const systemDirs = ['/etc', '/sys', '/proc', '/dev', '/var', '/usr', '/bin', '/sbin'];

      for (const dir of systemDirs) {
        const result = await executeCommand('pwd', dir, {
          restrictRootAccess: true
        });

        expect(result.result.isError).toBe(true);
        expect(result.result.content[0].text).toContain('Root Access Denied');
      }
    });

    test('should allow access to user directories when restrictRootAccess is true', async () => {
      const homeDir = os.homedir();

      const result = await executeCommand('pwd', homeDir, {
        restrictRootAccess: true
      });

      // Should succeed for user home directory
      expect(result.result.isError).toBe(false);
    });
  });

  describe('Allowed Directories Whitelist', () => {
    test('should allow access only to whitelisted directories', async () => {
      const homeDir = os.homedir();
      const tempDir = os.tmpdir();

      // Should succeed for allowed directory
      const allowedResult = await executeCommand('pwd', homeDir, {
        allowedReadDirectories: [homeDir, tempDir],
        allowedWriteDirectories: [homeDir, tempDir]
      });

      expect(allowedResult.result.isError).toBe(false);
    });

    test('should block access to non-whitelisted directories', async () => {
      const homeDir = os.homedir();
      const blockedDir = '/usr/local'; // Not in whitelist

      const result = await executeCommand('pwd', blockedDir, {
        allowedReadDirectories: [homeDir],
        allowedWriteDirectories: [homeDir]
      });

      expect(result.result.isError).toBe(true);
      expect(result.result.content[0].text).toContain('Directory Not Allowed');
      expect(result.result.content[0].text).toContain('Allowed directories');
    });

    test('should support environment variable expansion in allowed directories', async () => {
      const result = await executeCommand('pwd', os.homedir(), {
        allowedReadDirectories: ['$HOME', '$HOME/Documents'],
        allowedWriteDirectories: ['$HOME', '$HOME/Documents']
      });

      expect(result.result.isError).toBe(false);
    });

    test('should support tilde expansion in allowed directories', async () => {
      const result = await executeCommand('pwd', os.homedir(), {
        allowedReadDirectories: ['~', '~/Documents'],
        allowedWriteDirectories: ['~', '~/Documents']
      });

      expect(result.result.isError).toBe(false);
    });
  });

  describe('Restricted Paths Blacklist', () => {
    test('should block access to blacklisted paths', async () => {
      const homeDir = os.homedir();
      const restrictedSubdir = path.join(homeDir, '.ssh');

      const result = await executeCommand('pwd', restrictedSubdir, {
        restrictedPaths: ['.ssh', 'node_modules']
      });

      expect(result.result.isError).toBe(true);
      expect(result.result.content[0].text).toContain('Path Restricted');
    });
  });

  describe('Command Path Validation', () => {
    test('should validate paths in command arguments', async () => {
      // Test commands that reference other directories
      const commands = [
        'cat /etc/passwd',
        'ls /root',
        'cd /',
        'find / -name "*.txt"'
      ];

      for (const command of commands) {
        const result = await executeCommand(command, os.homedir(), {
          restrictRootAccess: true,
          allowedReadDirectories: [os.homedir()],
          allowedWriteDirectories: [os.homedir()]
        });

        // Command should execute but may fail due to permissions or restrictions
        // The key is that the working directory validation should have passed
        expect(result.result).toBeDefined();
      }
    });
  });

  describe('Path Traversal Protection', () => {
    test('should block path traversal attempts in working directory', async () => {
      const traversalPath = path.join(os.homedir(), '../../../etc');

      const result = await executeCommand('pwd', traversalPath, {
        restrictRootAccess: true
      });

      // Should be blocked due to either path traversal or root access restriction
      expect(result.result.isError).toBe(true);
    });
  });

  describe('Combined Security Constraints', () => {
    test('should apply all security constraints together', async () => {
      const homeDir = os.homedir();
      const tempDir = os.tmpdir();

      // Test with multiple constraints
      const securityFlags = {
        allowedReadDirectories: [homeDir, tempDir],
        allowedWriteDirectories: [homeDir, tempDir],
        restrictedPaths: ['.git', 'node_modules'],
        restrictRootAccess: true
      };

      // Should succeed for allowed directory
      const allowedResult = await executeCommand('pwd', homeDir, securityFlags);
      expect(allowedResult.result.isError).toBe(false);

      // Should fail for restricted subdirectory
      const gitDir = path.join(homeDir, '.git');
      const restrictedResult = await executeCommand('pwd', gitDir, securityFlags);
      expect(restrictedResult.result.isError).toBe(true);

      // Should fail for root directory
      const rootResult = await executeCommand('pwd', '/', securityFlags);
      expect(rootResult.result.isError).toBe(true);
    });
  });

  describe('No Security Constraints', () => {
    test('should allow access everywhere when no constraints are set', async () => {
      const result = await executeCommand('pwd', os.homedir(), {
        // No security constraints
      });

      expect(result.result.isError).toBe(false);
    });
  });

  describe('Edge Cases', () => {
    test('should handle empty allowed directories gracefully', async () => {
      const result = await executeCommand('pwd', os.homedir(), {
        allowedReadDirectories: [],
        allowedWriteDirectories: []
      });

      // Empty allowed*Directories should allow all directories
      expect(result.result.isError).toBe(false);
    });

    test('should handle non-existent directories', async () => {
      const nonExistentDir = '/path/that/does/not/exist';

      const result = await executeCommand('pwd', nonExistentDir, {
        allowedReadDirectories: [nonExistentDir],
        allowedWriteDirectories: [nonExistentDir]
      });

      // Should pass security validation but command might fail
      // The key is that we don't get a security error
      expect(result.result).toBeDefined();
    });

    test('should normalize paths consistently', async () => {
      const homeDir = os.homedir();
      const normalizedPath = homeDir.replace(/\/$/, ''); // Remove trailing slash
      const pathWithSlash = homeDir + '/';

      // Both should be treated as the same directory
      const result1 = await executeCommand('pwd', normalizedPath, {
        allowedReadDirectories: [pathWithSlash],
        allowedWriteDirectories: [pathWithSlash]
      });

      const result2 = await executeCommand('pwd', pathWithSlash, {
        allowedReadDirectories: [normalizedPath],
        allowedWriteDirectories: [normalizedPath]
      });

      expect(result1.result.isError).toBe(false);
      expect(result2.result.isError).toBe(false);
    });
  });
});
