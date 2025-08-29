import { mcpIntegrationService } from './mcpIntegrationService';

export interface MCPToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface MCPToolResult {
  id: string;
  result?: any;
  error?: string;
  isError?: boolean;
}

export class MCPToolService {
  private static instance: MCPToolService;
  private userId = 'default-user'; // In production, get from auth

  static getInstance(): MCPToolService {
    if (!MCPToolService.instance) {
      MCPToolService.instance = new MCPToolService();
    }
    return MCPToolService.instance;
  }

  async executeTool(toolCall: MCPToolCall): Promise<MCPToolResult> {
    try {
      console.log('Executing MCP tool:', toolCall.name, toolCall.arguments);
      
      // Check if MCP service is connected
      if (!mcpIntegrationService.connected) {
        await mcpIntegrationService.initialize();
      }

      const result = await mcpIntegrationService.executeTool(
        toolCall.name,
        toolCall.arguments,
        this.userId
      );

      return {
        id: toolCall.id,
        result
      };
    } catch (error) {
      console.error('MCP tool execution error:', error);
      return {
        id: toolCall.id,
        error: error instanceof Error ? error.message : 'Unknown error',
        isError: true
      };
    }
  }

  async getAvailableTools() {
    try {
      if (!mcpIntegrationService.connected) {
        await mcpIntegrationService.initialize();
      }

      const toolsData = await mcpIntegrationService.getAvailableTools(this.userId);
      return toolsData.available;
    } catch (error) {
      console.error('Failed to get available tools:', error);
      return [];
    }
  }

  // Parse tool calls from assistant messages (simplified)
  parseToolCalls(content: string): MCPToolCall[] {
    const toolCalls: MCPToolCall[] = [];
    
    // Look for patterns like: <tool_call name="gmail_send_message" args='{"to": "user@example.com", "subject": "Test", "body": "Hello"}' />
    const toolCallRegex = /<tool_call\s+name="([^"]+)"\s+args='([^']+)'\s*\/>/g;
    let match;

    while ((match = toolCallRegex.exec(content)) !== null) {
      try {
        const name = match[1];
        const args = JSON.parse(match[2]);
        
        toolCalls.push({
          id: Math.random().toString(36).substring(7),
          name,
          arguments: args
        });
      } catch (error) {
        console.error('Failed to parse tool call:', error);
      }
    }

    return toolCalls;
  }

  // Format tool results for display
  formatToolResult(result: MCPToolResult): string {
    if (result.isError) {
      return `❌ Tool execution failed: ${result.error}`;
    }

    try {
      const resultText = typeof result.result === 'string' 
        ? result.result 
        : JSON.stringify(result.result, null, 2);
      
      return `✅ Tool executed successfully:\n\`\`\`json\n${resultText}\n\`\`\``;
    } catch {
      return `✅ Tool executed successfully`;
    }
  }

  // Enhanced message processing for Claude Desktop-like experience
  async processMessageWithTools(content: string): Promise<{
    processedContent: string;
    toolCalls: MCPToolCall[];
    toolResults: MCPToolResult[];
  }> {
    const toolCalls = this.parseToolCalls(content);
    const toolResults: MCPToolResult[] = [];
    let processedContent = content;

    // Execute tools if found
    for (const toolCall of toolCalls) {
      const result = await this.executeTool(toolCall);
      toolResults.push(result);

      // Replace tool call in content with result
      const toolCallPattern = new RegExp(
        `<tool_call\\s+name="${toolCall.name}"\\s+args='[^']+'\\s*\\/?>`,
        'g'
      );
      
      processedContent = processedContent.replace(
        toolCallPattern,
        this.formatToolResult(result)
      );
    }

    return {
      processedContent,
      toolCalls,
      toolResults
    };
  }
}

export const mcpToolService = MCPToolService.getInstance();