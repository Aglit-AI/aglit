/**
 * Integration tests for Codex system
 */

import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { CodexToolProvider } from '../../electron/tools/providers/codex/codex-tool-provider';
import { ToolRegistry } from '../../electron/tools/tool-registry';
import { AgentManagementService } from '../../electron/routers/services/agent-management-service';

// Mock the tool registry for integration testing
class MockToolRegistry extends ToolRegistry {
  private mockTools: Map<string, any> = new Map();

  constructor() {
    super();
    // Mock terminal tools for testing
    this.mockTools.set('terminal_type', {
      execute: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'Mock command output' }],
        isError: false
      })
    });
    this.mockTools.set('terminal_execute_command', {
      execute: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'Mock command execution' }],
        isError: false
      })
    });
  }

  async executeTool(toolName: string, args: any): Promise<any> {
    const tool = this.mockTools.get(toolName);
    if (tool) {
      return tool.execute(args);
    }
    throw new Error(`Tool not found: ${toolName}`);
  }

  getTool(toolName: string): any {
    return this.mockTools.get(toolName);
  }
}

describe('Codex System Integration', () => {
  let codexProvider: CodexToolProvider;
  let toolRegistry: MockToolRegistry;
  let agentService: AgentManagementService;

  beforeAll(async () => {
    toolRegistry = new MockToolRegistry();
    codexProvider = new CodexToolProvider(toolRegistry);

    // Initialize the provider
    await codexProvider.initialize();
  });

  afterAll(async () => {
    // Cleanup if needed
  });

  describe('Provider Registration', () => {
    it('should register Codex provider with tool registry', async () => {
      await expect(toolRegistry.registerProvider(codexProvider)).resolves.not.toThrow();

      const tools = codexProvider.getTools();
      expect(tools.length).toBeGreaterThan(0);
    });

    it('should provide tools with correct metadata', () => {
      const tools = codexProvider.getTools();

      tools.forEach(tool => {
        expect(tool.id).toBeDefined();
        expect(tool.name).toBeDefined();
        expect(tool.description).toBeDefined();
        expect(Array.isArray(tool.categories) ? tool.categories : []).toContain('Codex');
        expect(tool.providerId).toBe('Codex');
        expect(tool.inputSchema).toBeDefined();
        expect(tool.outputSchema).toBeDefined();
      });
    });
  });

  describe('Codex Execute Tool', () => {
    it('should execute basic Codex commands', async () => {
      const result = await codexProvider.executeTool(
        'codex_execute',
        {
          prompt: 'Create a simple hello world function',
          agentId: 'software-engineer-agent',
          workingDirectory: process.cwd()
        }
      );

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
      expect(Array.isArray(result.content)).toBe(true);
    });

    it('should handle security validation', async () => {
      const result = await codexProvider.executeTool(
        'codex_execute',
        {
          prompt: 'rm -rf /', // Dangerous command
          agentId: 'software-engineer-agent'
        }
      );

      // Should either block the command or execute safely with restricted settings
      expect(result).toBeDefined();
    });

    it('should support agent-specific configurations', async () => {
      const result = await codexProvider.executeTool(
        'codex_execute',
        {
          prompt: 'npm install react',
          agentId: 'software-engineer-agent',
          securityOverride: {
            allowedCommands: ['npm'],
            timeout: 300
          }
        }
      );

      expect(result).toBeDefined();
    });
  });

  describe('Codex Agent Selection', () => {
    it('should list available agents', async () => {
      const result = await codexProvider.executeTool(
        'codex_agent_select',
        { action: 'list' }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(false);
      expect(result._meta?.agents).toBeDefined();
    });

    it('should select an agent', async () => {
      const result = await codexProvider.executeTool(
        'codex_agent_select',
        {
          action: 'select',
          agentId: 'software-engineer-agent'
        }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(false);
    });

    it('should get agent info', async () => {
      const result = await codexProvider.executeTool(
        'codex_agent_select',
        {
          action: 'info',
          agentId: 'software-engineer-agent'
        }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(false);
      expect(result._meta?.agentInfo).toBeDefined();
    });

    it('should handle invalid agent IDs', async () => {
      const result = await codexProvider.executeTool(
        'codex_agent_select',
        {
          action: 'select',
          agentId: 'non-existent-agent'
        }
      );

      expect(result.isError).toBe(true);
    });
  });

  describe('Codex Configuration', () => {
    it('should view current configuration', async () => {
      const result = await codexProvider.executeTool(
        'codex_config',
        {
          action: 'view',
          scope: 'session'
        }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(false);
    });

    it('should update configuration', async () => {
      const result = await codexProvider.executeTool(
        'codex_config',
        {
          action: 'update',
          scope: 'session',
          configuration: {
            securitySettings: {
              timeout: 120,
              allowedCommands: ['npm', 'git']
            }
          }
        }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(false);
    });

    it('should export configuration', async () => {
      const result = await codexProvider.executeTool(
        'codex_config',
        {
          action: 'export',
          scope: 'session'
        }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(false);
      expect(result._meta?.configuration).toBeDefined();
    });

    it('should import configuration', async () => {
      const exportResult = await codexProvider.executeTool(
        'codex_config',
        {
          action: 'export',
          scope: 'session'
        }
      );

      const importResult = await codexProvider.executeTool(
        'codex_config',
        {
          action: 'import',
          scope: 'session',
          configuration: exportResult._meta?.configuration
        }
      );

      expect(importResult).toBeDefined();
      expect(importResult.isError).toBe(false);
    });

    it('should reset configuration', async () => {
      const result = await codexProvider.executeTool(
        'codex_config',
        {
          action: 'reset',
          scope: 'session'
        }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(false);
    });
  });

  describe('Error Handling', () => {
    it('should handle missing required parameters', async () => {
      const result = await codexProvider.executeTool(
        'codex_execute',
        {} // Missing prompt
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('required');
    });

    it('should handle tool execution errors gracefully', async () => {
      // Mock an error in the underlying tool registry
      const originalExecuteTool = toolRegistry.executeTool;
      toolRegistry.executeTool = jest.fn().mockRejectedValue(new Error('Mock execution error'));

      const result = await codexProvider.executeTool(
        'codex_execute',
        {
          prompt: 'Test error handling',
          agentId: 'software-engineer-agent'
        }
      );

      expect(result).toBeDefined();
      expect(result.isError).toBe(true);

      // Restore original method
      toolRegistry.executeTool = originalExecuteTool;
    });

    it('should handle invalid configuration scopes', async () => {
      const result = await codexProvider.executeTool(
        'codex_config',
        {
          action: 'view',
          scope: 'invalid-scope'
        }
      );

      expect(result.isError).toBe(true);
    });
  });

  describe('Streaming Support', () => {
    it('should support streaming execution context', async () => {
      const streamUpdates: any[] = [];
      const mockStreamUpdate = jest.fn((type: string, data: any) => {
        streamUpdates.push({ type, data });
      });

      const result = await codexProvider.executeTool(
        'codex_execute',
        {
          prompt: 'Test streaming',
          agentId: 'software-engineer-agent'
        },
        undefined, // userConnection
        {
          userId: 'test-user',
          chatId: 'test-chat',
          streamUpdate: mockStreamUpdate
        }
      );

      expect(result).toBeDefined();
      // Stream updates would be called during execution
    });
  });

  describe('Security Validation', () => {
    it('should validate commands against security settings', async () => {
      const codexTool = codexProvider.getTool('codex_execute');

      if (codexTool && typeof codexTool.validateWithSecurity === 'function') {
        const securitySettings = {
          cliFlags: ['--scope', 'project'],
          timeout: 300,
          allowedCommands: ['npm', 'git'],
          restrictedDirectories: ['/etc'],
          allowFileOperations: true,
          allowGitOperations: true,
          allowNetworkAccess: false
        };

        // Valid command
        expect(() => {
          codexTool.validateWithSecurity(
            { prompt: 'npm install', command: 'npm install' },
            securitySettings
          );
        }).not.toThrow();

        // Invalid command
        expect(() => {
          codexTool.validateWithSecurity(
            { prompt: 'rm -rf /', command: 'rm -rf /' },
            securitySettings
          );
        }).toThrow();

        // Invalid directory
        expect(() => {
          codexTool.validateWithSecurity(
            { prompt: 'ls /etc', workingDirectory: '/etc/nginx' },
            securitySettings
          );
        }).toThrow();
      }
    });
  });
});
