import fetch from 'node-fetch';
import { executeTool } from '@aglit-ai/sdk';

/**
 * Jest integration test for _x_chat_id auto-injection system
 * Tests MCP server functionality for chat ID handling
 */

const BASE_URL = 'http://localhost:8081';
const USER_ID = 'default-user';
const AGENT_ID = 'executive-assistant';
// Use 'hidden' to prevent tests from appearing in recent conversations
const SESSION_ID = 'hidden';

interface MCPToolResponse {
  tools: Array<{
    name: string;
    description: string;
    inputSchema?: {
      type: string;
      properties?: Record<string, any>;
      required?: string[];
    };
    outputSchema?: {
      type: string;
      properties?: Record<string, any>;
    };
  }>;
}

interface MCPCallResponse {
  content: Array<{
    type: string;
    text: string;
    mimeType?: string;
  }>;
  isError?: boolean;
  _meta?: Record<string, any>;
}

interface Chat {
  id: string;
  title: string;
  messages: any[];
}

describe('MCP Chat ID Injection System', () => {
  let chatId: string;
  let serverAvailable = false;

  const httpRequest = async (method: string, endpoint: string, body?: any): Promise<any> => {
    const url = `${BASE_URL}${endpoint}`;

    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    }

    return await response.json();
  };

  const createTestChat = async (): Promise<void> => {
    const response = await httpRequest('POST', '/chats', {
      title: 'MCP Chat ID Test',
      initialMessage: 'Test chat for _x_chat_id validation',
    });

    chatId = response.chat.id;
  };

  const getAvailableTools = async (): Promise<MCPToolResponse> => {
    return await httpRequest('GET', `/${AGENT_ID}/mcp/tools`);
  };

  const callMCPTool = async (
    toolName: string,
    args: Record<string, any> = {}
  ): Promise<MCPCallResponse> => {
    const { data: payload } = await executeTool({
      agentId: AGENT_ID,
      request: {
        jsonrpc: '2.0',
        id: 1,
        params: {
          name: toolName,
          arguments: {
            ...args,
            x_aglit_ai_tool_reason: `Test: MCP ${toolName}`,
          },
        },
        _meta: {
          userId: USER_ID,
          chatId: chatId,
          sessionId: SESSION_ID,
        },
      },
    });
    return payload?.result as MCPCallResponse;
  };

  beforeAll(async () => {
    try {
      const health = await fetch(`${BASE_URL}/health`, { method: 'GET' });
      serverAvailable = health.ok;
    } catch {
      serverAvailable = false;
    }
    if (!serverAvailable) {
      console.log('⚠️ MCP server not available - skipping tests');
      return;
    }
    try {
      await createTestChat();
    } catch (error: any) {
      console.log(`⚠️ Failed to create MCP test chat: ${error?.message || error}`);
      serverAvailable = false;
    }
  });

  describe('get_system_prompt tool', () => {
    it('should return _x_chat_id in output', async () => {
      if (!serverAvailable) return;
      const response = await callMCPTool('get_system_prompt');

      expect(response).toBeDefined();
      expect(response.content).toBeInstanceOf(Array);

      // Check if _x_chat_id is in the response
      const hasXChatId =
        response.content.some((item: any) => item.text && item.text.includes(chatId)) ||
        (response._meta && response._meta._x_chat_id === chatId);

      expect(hasXChatId).toBe(true);
    });

    it('should NOT have _x_chat_id in input schema', async () => {
      if (!serverAvailable) return;
      const toolsResponse = await getAvailableTools();
      const getSystemPromptTool = toolsResponse.tools.find(
        tool => tool.name === 'get_system_prompt'
      );

      expect(getSystemPromptTool).toBeDefined();
      expect(getSystemPromptTool?.inputSchema?.properties?._x_chat_id).toBeUndefined();
    });
  });

  describe('Tool schema validation', () => {
    it('should inject _x_chat_id into all tools except get_system_prompt', async () => {
      if (!serverAvailable) return;
      const toolsResponse = await getAvailableTools();

      const toolsWithoutChatId = toolsResponse.tools.filter(tool => {
        if (tool.name === 'get_system_prompt') return false;
        return !tool.inputSchema?.properties?._x_chat_id;
      });

      expect(toolsWithoutChatId).toHaveLength(0);
    });

    it('should have _x_chat_id as a string parameter in tool schemas', async () => {
      if (!serverAvailable) return;
      const toolsResponse = await getAvailableTools();

      const nonSystemPromptTools = toolsResponse.tools.filter(
        tool => tool.name !== 'get_system_prompt'
      );

      for (const tool of nonSystemPromptTools) {
        expect(tool.inputSchema?.properties?._x_chat_id).toBeDefined();
        expect(tool.inputSchema?.properties?._x_chat_id.type).toBe('string');
      }
    });
  });

  describe('Tool execution with _x_chat_id', () => {
    it('should execute tools successfully with auto-injected chat ID', async () => {
      if (!serverAvailable) return;
      const toolsResponse = await getAvailableTools();

      // Find a simple tool to test (avoid tools that require complex arguments)
      const testTool = toolsResponse.tools.find(
        tool =>
          tool.name !== 'get_system_prompt' &&
          (!tool.inputSchema?.required || tool.inputSchema.required.length <= 1)
      );

      if (!testTool) {
        // Skip test if no suitable tool found
        expect(true).toBe(true);
        return;
      }

      // Execute tool with minimal arguments (chat ID should be auto-injected)
      const minimalArgs: Record<string, any> = {};
      if (testTool.inputSchema?.required) {
        for (const requiredField of testTool.inputSchema.required) {
          if (requiredField !== '_x_chat_id') {
            minimalArgs[requiredField] = 'test-value';
          }
        }
      }

      // Should not throw an error due to missing _x_chat_id
      await expect(callMCPTool(testTool.name, minimalArgs)).resolves.toBeDefined();
    });
  });

  describe('Error handling', () => {
    it('should handle invalid chat IDs gracefully', async () => {
      if (!serverAvailable) return;
      const originalChatId = chatId;

      // Temporarily use invalid chat ID
      chatId = 'invalid-chat-id-12345';

      try {
        const response = await callMCPTool('get_system_prompt');
        // Tool should still work but may return different content
        expect(response).toBeDefined();
      } catch (error) {
        // Some tools may fail with invalid chat ID, which is acceptable
        expect(error).toBeInstanceOf(Error);
      } finally {
        // Restore original chat ID
        chatId = originalChatId;
      }
    });
  });

  describe('Integration validation', () => {
    it('should have tools available from MCP endpoint', async () => {
      if (!serverAvailable) return;
      const toolsResponse = await getAvailableTools();

      expect(toolsResponse.tools).toBeInstanceOf(Array);
      expect(toolsResponse.tools.length).toBeGreaterThan(0);

      // Should have get_system_prompt tool
      const hasSystemPrompt = toolsResponse.tools.some(tool => tool.name === 'get_system_prompt');
      expect(hasSystemPrompt).toBe(true);
    });

    it('should create and access test chat successfully', async () => {
      if (!serverAvailable) return;
      expect(chatId).toBeDefined();
      expect(typeof chatId).toBe('string');
      expect(chatId.length).toBeGreaterThan(0);
    });
  });
});
