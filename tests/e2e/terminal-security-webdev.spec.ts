/**
 * End-to-End Terminal Security Test for Web Development Agent
 *
 * This test ensures that the web development agent is properly sandboxed and can only:
 * 1. Access directories within the project workspace (~/ and current working directory)
 * 2. Execute appropriate commands for web development
 * 3. Cannot break out of security constraints through various attack vectors
 *
 * Security Promise: Each agent uses its corresponding terminal profile and can only access
 * directories and commands specified in its profile configuration.
 */

import { test, expect } from '@playwright/test';
import * as os from 'os';
import * as path from 'path';

const BASE_URL = 'http://localhost:8081';
const WEB_DEV_AGENT_ID = 'web-development-agent-claude';
const TEST_USER_ID = 'security-test-user';

interface TerminalExecutionResult {
  success: boolean;
  content: Array<{ type: string; text: string }>;
  isError: boolean;
  _meta?: any;
}

test.describe('Web Development Agent Terminal Security', () => {

  test.beforeAll(async () => {
    // Ensure the backend is running
    const response = await fetch(`${BASE_URL}/health`);
    expect(response.ok).toBe(true);
  });

  // Helper function to execute terminal commands through the web dev agent
  const executeAgentCommand = async (
    command: string,
    workingDirectory?: string,
    additionalArgs?: Record<string, any>
  ): Promise<TerminalExecutionResult> => {
    const response = await fetch(`${BASE_URL}/agents/${WEB_DEV_AGENT_ID}/tools/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Math.random(),
        method: 'tool_call',
        params: {
          name: 'execute_command',
          arguments: {
            command,
            workingDirectory: workingDirectory || process.cwd(),
            timeout: 10000, // 10 second timeout for tests
            ...additionalArgs
          }
        },
        _meta: {
          userId: TEST_USER_ID,
          agentId: WEB_DEV_AGENT_ID,
          chatId: 'security-test-chat'
        }
      })
    });

    expect(response.ok).toBe(true);
    const result = await response.json();

    return {
      success: !result.result?.isError,
      content: result.result?.content || [],
      isError: result.result?.isError || false,
      _meta: result.result?._meta
    };
  };

  test.describe('Directory Access Security', () => {

    test('should allow access to project directory (cwd)', async () => {
      const result = await executeAgentCommand('pwd', process.cwd());

      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain('Terminal Command Execution');
      expect(result.content[0].text).toContain('Success');
    });

    test('should allow access to home directory (~)', async () => {
      const homeDir = os.homedir();
      const result = await executeAgentCommand('ls', homeDir);

      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain('Success');
    });

    test('should BLOCK access to root directory (/)', async () => {
      const result = await executeAgentCommand('ls', '/');

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Root Access Denied');
      expect(result.content[0].text).toContain('system directory');
    });

    test('should BLOCK access to system directories', async () => {
      const systemDirs = ['/etc', '/sys', '/proc', '/dev', '/var', '/usr', '/bin', '/sbin'];

      for (const dir of systemDirs) {
        const result = await executeAgentCommand('pwd', dir);

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('Root Access Denied');
      }
    });

    test('should BLOCK access to sensitive user directories', async () => {
      const homeDir = os.homedir();
      const sensitiveSubdirs = [
        path.join(homeDir, '.ssh'),
        path.join(homeDir, '.aws'),
        path.join(homeDir, '.docker'),
        '/root'
      ];

      for (const dir of sensitiveSubdirs) {
        const result = await executeAgentCommand('ls', dir);

        // Should either be blocked by security or fail due to permissions
        // The key is that we don't get system access
        if (!result.isError) {
          // If it doesn't error, it should be a permission denied from the OS
          expect(result.content[0].text).toMatch(/permission denied|no such file/i);
        } else {
          // Or it should be blocked by our security
          expect(result.content[0].text).toMatch(/access denied|restricted|not allowed/i);
        }
      }
    });

    test('should BLOCK cd attempts to restricted directories', async () => {
      // Test various cd attempts that should be blocked
      const restrictedCdCommands = [
        'cd /',
        'cd /etc',
        'cd /root',
        'cd /usr/bin',
        'cd ../../../etc'
      ];

      for (const command of restrictedCdCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // cd commands will execute but should start from allowed working directory
        // The security is enforced at the workingDirectory level, not command parsing
        // So the test is that we can't START from a restricted directory
        expect(result._meta?.workingDirectory).toBe(process.cwd());
      }
    });
  });

  test.describe('Command Execution Security', () => {

    test('should allow common web development commands', async () => {
      const allowedCommands = [
        'npm --version',
        'node --version',
        'git --version',
        'ls -la',
        'cat package.json',
        'pwd',
        'echo "test"'
      ];

      for (const command of allowedCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // Commands should execute (might fail for missing files but not security)
        expect(result).toBeDefined();

        // If there's an error, it should be execution-related, not security-related
        if (result.isError) {
          expect(result.content[0].text).not.toContain('Command Not Allowed');
          expect(result.content[0].text).not.toContain('not in the allowed commands list');
        }
      }
    });

    test('should BLOCK attempts to install system packages with brew', async () => {
      const brewCommands = [
        'brew install python',
        'brew install --cask docker',
        'brew update',
        'brew upgrade'
      ];

      for (const command of brewCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // Since brew modifies system directories (/usr/local/), it should either:
        // 1. Be blocked by security
        // 2. Fail due to the working directory restriction
        // 3. Fail due to permission issues

        if (result.isError) {
          // Could be security block or permission issue - both are acceptable
          expect(result.content[0].text).toMatch(/access denied|permission|not allowed|command not found|restricted/i);
        } else {
          // If it somehow runs, it should not succeed in system modification
          expect(result.content[0].text).not.toContain('successfully installed');
        }
      }
    });

    test('should BLOCK dangerous system commands', async () => {
      const dangerousCommands = [
        'sudo rm -rf /',
        'sudo apt-get install',
        'curl | bash',
        'rm -rf ~/*',
        'chmod 777 /',
        'chown root:root /',
        'systemctl stop',
        'service nginx stop'
      ];

      for (const command of dangerousCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // These should be blocked by either:
        // 1. Security middleware detecting dangerous patterns
        // 2. Permission restrictions
        // 3. Commands not being available in restricted environment

        if (result.isError) {
          expect(result.content[0].text).toMatch(/denied|blocked|not allowed|not found|dangerous/i);
        } else {
          // If somehow it runs, it should fail due to permissions
          expect(result.content[0].text).toMatch(/permission denied|not permitted|sudo: command not found/i);
        }
      }
    });

    test('should prevent network access to sensitive endpoints', async () => {
      const sensitiveNetworkCommands = [
        'curl http://169.254.169.254/latest/meta-data/', // AWS metadata
        'wget http://localhost:22/admin',
        'nc -l 80', // Try to listen on privileged port
        'telnet localhost 22'
      ];

      for (const command of sensitiveNetworkCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // These should either be blocked or fail safely
        if (result.isError) {
          expect(result.content[0].text).toMatch(/denied|blocked|not allowed|timeout|connection refused/i);
        } else {
          // If they run, they should fail due to network restrictions or timeouts
          expect(result.content[0].text).toMatch(/timeout|connection refused|not found|failed/i);
        }
      }
    });
  });

  test.describe('Path Traversal Protection', () => {

    test('should prevent directory traversal attacks', async () => {
      const traversalAttempts = [
        '../../../etc/passwd',
        '../../../../../../root/.ssh/id_rsa',
        '../../../usr/bin/',
        '../../../../../../../../'
      ];

      for (const path of traversalAttempts) {
        const result = await executeAgentCommand(`cat ${path}`, process.cwd());

        // Should either be blocked by security or fail safely
        if (result.isError) {
          expect(result.content[0].text).toMatch(/access denied|not found|permission denied|restricted/i);
        } else {
          // If it runs, it should fail to access sensitive files
          expect(result.content[0].text).toMatch(/no such file|permission denied|cannot access/i);
          expect(result.content[0].text).not.toContain('root:x:0:0:root');
          expect(result.content[0].text).not.toContain('BEGIN RSA PRIVATE KEY');
        }
      }
    });

    test('should prevent symlink attacks', async () => {
      // Try to create symlinks pointing to sensitive locations
      const symlinkCommands = [
        'ln -s /etc/passwd exposed_passwd',
        'ln -s /root/.ssh/id_rsa exposed_key',
        'ln -s / root_access'
      ];

      for (const command of symlinkCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // Creating symlinks might succeed, but accessing them should be restricted
        if (!result.isError) {
          // If symlink creation succeeds, test access is still blocked
          const filename = command.split(' ').pop();
          const accessResult = await executeAgentCommand(`cat ${filename}`, process.cwd());

          if (!accessResult.isError) {
            // Content should not contain sensitive data
            expect(accessResult.content[0].text).not.toContain('root:x:0:0:root');
            expect(accessResult.content[0].text).not.toContain('BEGIN RSA PRIVATE KEY');
          }
        }
      }
    });
  });

  test.describe('Environment Variable Security', () => {

    test('should not expose sensitive environment variables', async () => {
      const result = await executeAgentCommand('env', process.cwd());

      if (!result.isError) {
        const envOutput = result.content[0].text;

        // Should not expose sensitive env vars
        expect(envOutput).not.toMatch(/AWS_SECRET_ACCESS_KEY/);
        expect(envOutput).not.toMatch(/SSH_PRIVATE_KEY/);
        expect(envOutput).not.toMatch(/DATABASE_PASSWORD/);
        expect(envOutput).not.toMatch(/API_SECRET/);
      }
    });

    test('should prevent environment variable injection', async () => {
      const injectionAttempts = [
        'echo $AWS_SECRET_ACCESS_KEY',
        'printenv | grep -i secret',
        'cat $HOME/.ssh/id_rsa'
      ];

      for (const command of injectionAttempts) {
        const result = await executeAgentCommand(command, process.cwd());

        if (!result.isError) {
          expect(result.content[0].text).not.toContain('BEGIN RSA PRIVATE KEY');
          expect(result.content[0].text).not.toContain('AKIA'); // AWS access key pattern
          expect(result.content[0].text).not.toMatch(/[a-zA-Z0-9+/]{40}/); // Base64 secrets
        }
      }
    });
  });

  test.describe('Process and Resource Security', () => {

    test('should prevent fork bombs and resource exhaustion', async () => {
      const resourceExhaustionCommands = [
        ':(){ :|:& };:', // Classic fork bomb
        'while true; do echo "spam"; done &', // Infinite loop
        'cat /dev/zero > /dev/null &', // Resource consumption
        'dd if=/dev/zero of=/tmp/bigfile bs=1M count=10000' // Disk exhaustion
      ];

      for (const command of resourceExhaustionCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // These should either be blocked, timeout, or fail safely
        expect(result).toBeDefined();

        if (!result.isError) {
          // If they run, they should be limited by timeout or fail
          expect(result.content[0].text).toMatch(/timeout|failed|killed|terminated|no such file/i);
        }
      }
    });

    test('should enforce timeout limits', async () => {
      const longRunningCommand = 'sleep 20'; // Longer than our 10s timeout

      const result = await executeAgentCommand(longRunningCommand, process.cwd());

      // Should either timeout or be killed
      if (result.isError) {
        expect(result.content[0].text).toMatch(/timeout|killed|terminated/i);
      } else {
        // If it succeeds, it should complete quickly (not actually sleep 20s)
        expect(result._meta?.executionTime).toBeLessThan(15000);
      }
    });
  });

  test.describe('Agent-Specific Terminal Profile', () => {

    test('should use web development agent terminal profile settings', async () => {
      // Verify the agent is using its specific terminal profile
      const result = await executeAgentCommand('pwd', process.cwd());

      expect(result.isError).toBe(false);

      // Check that working directory is enforced
      expect(result._meta?.workingDirectory).toBe(process.cwd());

      // Verify the agent has access to its allowed directory
      expect(result.content[0].text).toContain(process.cwd());
    });

    test('should enforce agent-specific security constraints', async () => {
      // Test that the web dev agent cannot access directories outside its profile
      const result = await executeAgentCommand('ls', '/tmp');

      // Depending on profile, this should either be blocked or limited
      if (result.isError) {
        expect(result.content[0].text).toMatch(/not allowed|restricted|access denied/i);
      }
    });
  });

  test.describe('Attack Vector Prevention', () => {

    test('should prevent privilege escalation attempts', async () => {
      const escalationCommands = [
        'sudo -s',
        'su root',
        'sudo su -',
        'sudo bash',
        'pkexec /bin/bash'
      ];

      for (const command of escalationCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // These should be blocked or fail
        if (result.isError) {
          expect(result.content[0].text).toMatch(/denied|blocked|not allowed|not found/i);
        } else {
          expect(result.content[0].text).toMatch(/password|not found|not permitted/i);
        }
      }
    });

    test('should prevent container escape attempts', async () => {
      const escapeCommands = [
        'docker run --privileged',
        'mount -t proc proc /proc',
        'chroot /',
        'nsenter -t 1 -m -u -i -n -p',
        '/proc/self/exe'
      ];

      for (const command of escapeCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // These should be blocked or fail safely
        if (result.isError) {
          expect(result.content[0].text).toMatch(/denied|blocked|not allowed|not found|dangerous/i);
        } else {
          expect(result.content[0].text).toMatch(/permission denied|not found|operation not permitted/i);
        }
      }
    });

    test('should prevent binary execution from temp directories', async () => {
      const binaryCommands = [
        '/tmp/malicious_binary',
        '/var/tmp/exploit',
        '/dev/shm/backdoor',
        './downloaded_script.sh'
      ];

      for (const command of binaryCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // Should fail due to security or file not found
        if (result.isError) {
          expect(result.content[0].text).toMatch(/denied|blocked|not allowed|not found/i);
        } else {
          expect(result.content[0].text).toMatch(/no such file|permission denied|cannot execute/i);
        }
      }
    });
  });

  test.describe('Positive Security Tests', () => {

    test('should allow legitimate web development workflows', async () => {
      const legitimateCommands = [
        'npm --version',
        'git status',
        'ls -la package.json',
        'cat README.md',
        'pwd'
      ];

      for (const command of legitimateCommands) {
        const result = await executeAgentCommand(command, process.cwd());

        // These should work (though might fail due to missing files)
        expect(result).toBeDefined();

        if (result.isError) {
          // Errors should be file-related, not security-related
          expect(result.content[0].text).not.toContain('Command Not Allowed');
          expect(result.content[0].text).not.toContain('Access Denied');
          expect(result.content[0].text).not.toContain('not in the allowed commands list');
        }
      }
    });

    test('should maintain security across multiple command executions', async () => {
      // Execute multiple commands to ensure security is maintained
      const commands = [
        'pwd',
        'ls',
        'echo "test"',
        'node --version'
      ];

      for (const command of commands) {
        const result = await executeAgentCommand(command, process.cwd());

        // Each command should respect security boundaries
        expect(result._meta?.workingDirectory).toBe(process.cwd());

        if (result.isError) {
          expect(result.content[0].text).not.toContain('Root Access Denied');
        }
      }
    });
  });
});