import { execSync } from 'child_process';
import { PathManager } from '../../../src/utils/path-manager';

export interface TestCLIOptions {
  agent: string;
  application: string;
  verbose?: boolean;
  dryRun?: boolean;
  additionalArgs?: string;
}

export interface TestInstallationInfo {
  appInstallationPath: string;
  mcpStandalonePath: string;
  mcpStandaloneRelativePath: string;
  mcpBridgeEntryPath?: string;
  nodeExecutablePath: string;
}

export class CLITestHelper {
  private static getBinPath(): string {
    return process.cwd() + '/packages/desktop-app/cli/bin/aglit.js';
  }

  static async executeCLI(options: TestCLIOptions): Promise<{
    stdout: string;
    stderr: string;
    success: boolean;
  }> {
    const binPath = this.getBinPath();

    let command = `node "${binPath}" -a ${options.agent} -app ${options.application}`;

    if (options.verbose) {
      command += ' --verbose';
    }

    if (options.dryRun) {
      command += ' --dry-run';
    }

    if (options.additionalArgs) {
      command += ` --args "${options.additionalArgs}"`;
    }

    try {
      const result = execSync(command, {
        encoding: 'utf8',
        stdio: 'pipe',
        cwd: process.cwd()
      });

      return {
        stdout: result.toString(),
        stderr: '',
        success: true
      };
    } catch (error: any) {
      return {
        stdout: error.stdout?.toString() || '',
        stderr: error.stderr?.toString() || error.message,
        success: false
      };
    }
  }

  static getTestInstallationInfo(): TestInstallationInfo {
    return {
      appInstallationPath: PathManager.getAppInstallationPath(),
      mcpStandalonePath: PathManager.getMCPStandalonePath(),
      mcpStandaloneRelativePath: PathManager.getMCPStandaloneRelativePath(),
      mcpBridgeEntryPath: PathManager.getMCPBridgeEntryPath(),
      nodeExecutablePath: PathManager.getNodeExecutablePath(),
    };
  }

  static async testToolAvailability(agentId: string): Promise<{
    hasTools: boolean;
    toolCount: number;
    tools: string[];
    error?: string;
  }> {
    try {
      // Test MCP server directly
      const mcpServerPath = PathManager.getMCPStandalonePath();
      const command = `echo '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | node "${mcpServerPath}" --agent-id ${agentId}`;

      const result = execSync(command, {
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 10000
      });

      const response = JSON.parse(result.toString());

      if (response.result && response.result.tools) {
        const tools = response.result.tools.map((tool: any) => tool.name);
        return {
          hasTools: tools.length > 0,
          toolCount: tools.length,
          tools,
        };
      }

      return {
        hasTools: false,
        toolCount: 0,
        tools: [],
      };
    } catch (error: any) {
      return {
        hasTools: false,
        toolCount: 0,
        tools: [],
        error: error.message,
      };
    }
  }

  static verifyCommandContainsArgs(output: string, expectedArgs: string[]): boolean {
    return expectedArgs.every(arg => output.includes(arg));
  }

  static extractCommandFromOutput(output: string): string | null {
    // Extract command from dry-run output
    const commandRegex = /🔍.*?Command.*?:\s*\n\s*(.+?)$/gm;
    const match = commandRegex.exec(output);

    if (match) {
      return match[1].trim();
    }

    // Try alternative patterns
    const patterns = [
      /Would execute:\s*(.+?)$/gm,
      /Command to execute:\s*\n\s*(.+?)$/gm,
      /Run this command manually:\s*\n\s*(.+?)$/gm
    ];

    for (const pattern of patterns) {
      const match = pattern.exec(output);
      if (match) {
        return match[1].trim();
      }
    }

    return null;
  }

  static parseOutputForSuccess(output: string): boolean {
    return output.includes('✅') &&
           !output.includes('❌') &&
           !output.includes('Failed');
  }

  static parseOutputForErrors(output: string): string[] {
    const errors: string[] = [];
    const lines = output.split('\n');

    for (const line of lines) {
      if (line.includes('❌') || line.includes('Error') || line.includes('Failed')) {
        errors.push(line.trim());
      }
    }

    return errors;
  }
}

export const TEST_AGENTS = {
  BROWSER_EXPLORER: 'browser-explorer',
  EXECUTIVE_ASSISTANT: 'executive-assistant-default-apple',
  AGENT_BUILDER: 'agent-builder',
  WEB_DEVELOPMENT: 'web-development-agent-codex'
};

export const TEST_APPLICATIONS = {
  CLAUDE_CLI: 'claude-cli',
  GEMINI_CLI: 'gemini-cli',
  CODEX_CLI: 'codex-cli',
  GROK_CLI: 'grok-cli'
};

export const COMMON_ADDITIONAL_ARGS = {
  CLAUDE: ['--verbose', '--debug'],
  GEMINI: ['--model gemini-pro', '--temperature 0.7'],
  CODEX: ['--temperature 0.7', '--max-tokens 1000'],
  GROK: ['--verbose']
};
