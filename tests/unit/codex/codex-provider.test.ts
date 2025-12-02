/**
 * Unit tests for Codex Tool Provider
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { CodexToolProvider } from '../../../packages/desktop-app/electron/tools/providers/codex/codex-tool-provider';
import { ToolRegistry } from '../../../packages/desktop-app/electron/tools/tool-registry';

// Mock dependencies
jest.mock('../../../packages/desktop-app/electron/tools/tool-registry');

describe('CodexToolProvider', () => {
  let codexProvider: CodexToolProvider;
  let mockToolRegistry: jest.Mocked<ToolRegistry>;

  beforeEach(() => {
    mockToolRegistry = {
      getTool: jest.fn(),
      executeTool: jest.fn(),
      executeToolTyped: jest.fn(),
      registerProvider: jest.fn(),
      getProviders: jest.fn(),
      getAllTools: jest.fn()
    } as any;

    codexProvider = new CodexToolProvider(mockToolRegistry);
  });

  describe('Tool Registration', () => {
    it('should register all core Codex tools', () => {
      const tools = codexProvider.getTools();

      expect(tools).toHaveLength(3);

      const toolNames = tools.map(tool => tool.id);
      expect(toolNames).toContain('codex_execute');
      expect(toolNames).toContain('codex_agent_select');
      expect(toolNames).toContain('codex_config');
    });

    it('should provide correct tool categories', () => {
      const tools = codexProvider.getTools();

      tools.forEach(tool => {
      expect(Array.isArray(tool.categories) ? tool.categories : []).toContain('Codex');
        expect(tool.providerId).toBe('Codex');
      });
    });

    it('should provide valid input schemas for all tools', () => {
      const tools = codexProvider.getTools();

      tools.forEach(tool => {
        expect(tool.inputSchema).toBeDefined();
        expect(tool.inputSchema!.type).toBe('object');
        expect(tool.inputSchema!.properties).toBeDefined();
      });
    });
  });

  describe('Tool Execution', () => {
    it('should execute codex_execute tool', async () => {
      const mockResult = {
        content: [{ type: 'text', text: 'Mock execution result' }],
        isError: false
      };

      const result = await codexProvider.executeTool(
        'codex_execute',
        { prompt: 'Test prompt' }
      );

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
    });

    it('should handle unknown tool names', async () => {
      const result = await codexProvider.executeTool(
        'unknown_tool',
        {}
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Unknown Codex tool');
    });

    it('should validate tool arguments', async () => {
      const result = await codexProvider.executeTool(
        'codex_execute',
        {} // Missing required prompt
      );

      expect(result.isError).toBe(true);
    });
  });

  describe('Provider Configuration', () => {
    it('should have correct provider properties', () => {
      expect(codexProvider.name).toBe('Codex');
      expect(codexProvider.requiresAuth).toBe(false);
    });

    it('should provide available tools metadata', () => {
      const availableTools = codexProvider.getAvailableTools();

      expect(availableTools).toHaveLength(3);

      availableTools.forEach(tool => {
        expect(tool.id).toBeDefined();
        expect(tool.name).toBeDefined();
        expect(tool.description).toBeDefined();
      expect(Array.isArray(tool.categories) ? tool.categories : []).toContain('Codex');
        expect(tool.inputSchema).toBeDefined();
      });
    });

    it('should return tool by ID', () => {
      const tool = codexProvider.getTool('codex_execute');
      expect(tool).toBeDefined();
      // Cast to any to access property for test purposes
      expect((tool as any)?.id).toBe('codex_execute');

      const nonExistentTool = codexProvider.getTool('non_existent');
      expect(nonExistentTool).toBeUndefined();
    });
  });

  describe('Codex CLI Integration', () => {
    it('should check Codex availability', async () => {
      mockToolRegistry.executeTool.mockResolvedValue({
        content: [{ type: 'text', text: 'codex version 1.0.0' }],
        isError: false
      });

      const isAvailable = await codexProvider.checkCodexAvailability();
      expect(typeof isAvailable).toBe('boolean');
    });

    it('should get Codex system information', async () => {
      mockToolRegistry.executeTool
        .mockResolvedValueOnce({
          content: [{ type: 'text', text: 'codex version 1.0.0' }],
          isError: false
        })
        .mockResolvedValueOnce({
          content: [{ type: 'text', text: 'tool1\ntool2\ntool3' }],
          isError: false
        });

      const info = await codexProvider.getCodexInfo();

      expect(info).toHaveProperty('available');
      expect(info).toHaveProperty('cliName');
      expect(info).toHaveProperty('version');
      expect(info).toHaveProperty('availableTools');
      expect(info).toHaveProperty('registeredCodexTools');
      expect(info).toHaveProperty('toolCount');
    });

    it('should handle Codex CLI unavailability gracefully', async () => {
      mockToolRegistry.executeTool.mockRejectedValue(new Error('Command not found'));

      const isAvailable = await codexProvider.checkCodexAvailability();
      expect(isAvailable).toBe(false);

      const info = await codexProvider.getCodexInfo();
      expect(info.available).toBe(false);
    });
  });

  describe('Initialization', () => {
    it('should initialize provider successfully', async () => {
      mockToolRegistry.executeTool.mockResolvedValue({
        content: [{ type: 'text', text: 'codex version 1.0.0' }],
        isError: false
      });

      await expect(codexProvider.initialize()).resolves.not.toThrow();
    });

    it('should handle initialization with unavailable CLI', async () => {
      mockToolRegistry.executeTool.mockRejectedValue(new Error('Command not found'));

      await expect(codexProvider.initialize()).resolves.not.toThrow();
    });
  });
});
