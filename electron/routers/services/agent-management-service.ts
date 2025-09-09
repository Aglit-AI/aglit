import { Request, Response } from 'express';

import { 
  UpdatedChatContext,
  CallToolRequest, 
  CallToolResult, 
  CallToolResultChunk, 
  TextContent, 
  JSONRPCResponse 
} from '../../../shared/types/api.js';
import { AgentConfig } from '../../../shared/types/agent-types.js';
import { getDefaultAgents } from '../../config/default-agents.js';
import { ToolRegistry } from '../../tools/tool-registry.js';

// Helper function to get tool context with fallback to default
const getToolContext = (toolName: string, agentContexts?: Record<string, string>): string => {
  return agentContexts?.[toolName] || `Use the ${toolName} tool`;
};

export class AgentManagementService {
  constructor(private toolRegistry: ToolRegistry) {}

  private getDefaultAgent(agentId: string) {
    const defaultAgents = getDefaultAgents();
    return defaultAgents.find(agent => agent.id === agentId);
  }

  // Get all agents
  async getAllAgents(): Promise<AgentConfig[]> {
    const defaultAgents = getDefaultAgents();
    // TODO: Also load user-created agents from database
    return defaultAgents;
  }

  // Get agent data
  async getAgent(agentId: string): Promise<AgentConfig | null> {
    const defaultAgent = this.getDefaultAgent(agentId);
    if (defaultAgent) {
      return defaultAgent;
    }
    // TODO: Fallback to local database lookup
    return null;
  }

  // Streaming version of executeAgentTool for real-time updates
  async executeAgentToolStreaming(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      const { toolName, arguments: args, userId, chatId } = req.body;

      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }

      // Look up agent tools from the agent management service with DEFAULT_AGENTS fallback
      const agentConfig = await this.getAgent(agentId);
      if (!agentConfig) {
        res.status(404).json({ error: 'Agent not found' });
        return;
      }

      const agenttoolIds = agentConfig.toolIds;
      
      // Check if tool is in agent's static configuration
      const hasStaticAccess = agenttoolIds.includes(toolName);
      
      // If not in static config, check if it's a dynamically loaded tool that the agent should have access to
      const toolExists = this.toolRegistry.getTool(toolName);
      
      if (!hasStaticAccess && !toolExists) {
        res.status(403).json({
          error: `Agent ${agentId} does not have access to tool: ${toolName}`,
          availableTools: agenttoolIds,
        });
        return;
      }
      
      // For dynamically loaded tools, verify the agent is allowed to use them
      // This is a temporary solution - in the future we may want more granular control
      if (!hasStaticAccess && toolExists) {
        // Allow browser tools for browser-explorer agent
        if (agentId === 'browser-explorer' && toolName.includes('browser')) {
          // Allow access to dynamically loaded browser tools
        } else if (agentId === 'browser-explorer' && ['create_browser_session', 'close_browser_session', 'navigate_to_url', 'click_element', 'fill_input', 'wait_for_selector', 'get_text_content', 'get_element_attribute', 'get_page_title', 'get_page_url', 'take_screenshot', 'execute_javascript'].includes(toolName)) {
          // Allow access to specific browser automation tools for browser-explorer agent
        } else {
          res.status(403).json({
            error: `Agent ${agentId} does not have access to tool: ${toolName}`,
            availableTools: agenttoolIds,
          });
          return;
        }
      }

      // Set up Server-Sent Events streaming
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Cache-Control',
      });

      try {        
        // Execute the tool without streaming support
        const result = await this.toolRegistry.executeTool(toolName, args, userId, chatId, undefined, undefined);
        
        const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);
        console.log(`🔧 [TOOL RESULT] Tool ${toolName}: ${resultSizeKB}KB, isError: ${result?.isError}, hasContent: ${!!result?.content}, hasUpdatedContext: ${!!result?.updatedContext}`);

        // Send only the final result
        const event = JSON.stringify({ type: 'result', data: result, timestamp: Date.now() });
        res.write(`data: ${event}\n\n`);

      } catch (toolError: any) {
        console.error(`Tool execution error for ${toolName}:`, toolError);
        const event = JSON.stringify({ 
          type: 'error', 
          data: { 
            error: toolError.message || 'Tool execution failed',
            stack: toolError.stack
          }, 
          timestamp: Date.now() 
        });
        res.write(`data: ${event}\n\n`);
      } finally {
        res.end();
      }

    } catch (error: any) {
      console.error('Stream setup error:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to start tool execution stream' });
      }
    }
  }

  async executeAgentTool(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      
      // Parse MCP-compliant request body 
      const { params } = req.body as any; // CallToolRequest has params structure
      const { name: toolName, arguments: args = {} } = params;
      const { _meta = {} } = req.body as any;
      const userId = 'default-user'; // TODO: Extract from auth
      const chatId = args.chatId || _meta.chatId;
      const stream = _meta.stream === true;
      const progressToken = _meta.progressToken; // MCP progress token for notifications

      if (!toolName) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32602,
            message: 'Tool name is required'
          }
        };
        res.status(400).json(errorResponse);
        return;
      }

      // Look up agent tools from the agent management service with DEFAULT_AGENTS fallback
      const agentConfig = await this.getAgent(agentId);
      if (!agentConfig) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32001,
            message: 'Agent not found'
          }
        };
        res.status(404).json(errorResponse);
        return;
      }

      const agenttoolIds = agentConfig.toolIds;
      
      // Check if tool is in agent's static configuration
      const hasStaticAccess = agenttoolIds.includes(toolName);
      
      // If not in static config, check if it's a dynamically loaded tool that the agent should have access to
      const toolExists = this.toolRegistry.getTool(toolName);
      
      if (!hasStaticAccess && !toolExists) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32003,
            message: `Agent ${agentId} does not have access to tool: ${toolName}`,
            data: { availableTools: agenttoolIds }
          }
        };
        res.status(403).json(errorResponse);
        return;
      }
      
      // For dynamically loaded tools, verify the agent is allowed to use them
      if (!hasStaticAccess && toolExists) {
        // Allow browser tools for browser-explorer agent
        if (agentId === 'browser-explorer' && toolName.includes('browser')) {
          // Allow access to dynamically loaded browser tools
        } else if (agentId === 'browser-explorer' && ['create_browser_session', 'close_browser_session', 'navigate_to_url', 'click_element', 'fill_input', 'wait_for_selector', 'get_text_content', 'get_element_attribute', 'get_page_title', 'get_page_url', 'take_screenshot', 'execute_javascript'].includes(toolName)) {
          // Allow access to specific browser automation tools for browser-explorer agent
        } else {
          const errorResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            error: {
              code: -32003,
              message: `Agent ${agentId} does not have access to tool: ${toolName}`,
              data: { availableTools: agenttoolIds }
            }
          };
          res.status(403).json(errorResponse);
          return;
        }
      }

      if (stream) {
        // Set up Server-Sent Events streaming response
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Cache-Control',
        });

        try {
          // Execute tool with streaming callback
          const result = await this.toolRegistry.executeTool(
            toolName, 
            args, 
            userId, 
            chatId, 
            undefined, // chat object
            (type: string, data: any) => {
              // Send MCP JSON-RPC progress notifications
              if (progressToken) {
                const progressNotification = {
                  jsonrpc: '2.0',
                  method: 'notifications/progress',
                  params: {
                    progressToken,
                    progress: data.progress || ((data.completedFiles || 0) / (data.totalFiles || 1)) * 100,
                    total: data.totalFiles || 100,
                    message: data.status || data.message || `${type}: Processing...`
                  }
                };
                res.write(`data: ${JSON.stringify(progressNotification)}\n\n`);
              }
            }
          );

          // Result should already be in MCP format
          const mcpResult: CallToolResult = result;

          const finalResponse: JSONRPCResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            result: mcpResult
          };
          
          // Send final JSON-RPC response in SSE format
          res.write(`data: ${JSON.stringify(finalResponse)}\n\n`);
          res.end();

        } catch (error: any) {
          const errorResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            error: {
              code: -32000,
              message: error.message || 'Tool execution failed'
            }
          };
          // Send final JSON-RPC error response in SSE format
          res.write(`data: ${JSON.stringify(errorResponse)}\n\n`);
          res.end();
        }
      } else {
        // Non-streaming execution
        const result = await this.toolRegistry.executeTool(toolName, args, userId, chatId);
        
        const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);
        console.log(`🔧 [TOOL RESULT] Tool ${toolName}: ${resultSizeKB}KB, isError: ${result?.isError}, hasContent: ${!!result?.content}, hasUpdatedContext: ${!!result?.updatedContext}`);

        // Result should already be in MCP format
        const mcpResult: CallToolResult = result;
        
        // Include updated context in _meta if present
        if (result.updatedContext) {
          const { chatId: updatedChatId, chat } = result.updatedContext;
          
          const updatedChatContext: UpdatedChatContext = {
            chatId: updatedChatId,
            chat,
            hasContextVariables: !!(chat.contextVariables),
            variableNames: Object.keys(chat.contextVariables || {}),
            vectorSetIds: Object.keys(chat.contextVectorSets || {})
          };
          
          mcpResult._meta = {
            ...(mcpResult._meta || {}),
            updatedChatContext
          };
          console.log(`📤 [RESPONSE] Including updatedChatContext in response with ${Object.keys(chat.contextVariables || {}).length} variables`);
        }

        const response: JSONRPCResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          result: mcpResult
        };

        res.json(response);
      }

    } catch (error: any) {
      console.error('Execute tool error:', error);

      // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
      if (
        error instanceof Error &&
        error.message === 'SCOPE_REQUIRED' &&
        (error as any).scopeError
      ) {
        const scopeError = (error as any).scopeError;
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32004,
            message: 'Authentication required',
            data: {
              requiredScope: scopeError.requiredScope,
              providerId: scopeError.providerId,
              authUrl: scopeError.authUrl
            }
          }
        };
        res.status(200).json(errorResponse);
        return;
      }

      const errorResponse = {
        jsonrpc: '2.0',
        id: req.body.id || null,
        error: {
          code: -32000,
          message: error instanceof Error ? error.message : 'Failed to execute tool'
        }
      };
      res.status(500).json(errorResponse);
    }
  }

  async listAgents(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      // Get all available agents from the default agents configuration
      const allAgents = await this.getAllAgents();
      
      // Map to the expected format for the frontend
      const agents = allAgents.map(agent => ({
        id: agent.id,
        name: agent.name || agent.id,
        userId,
        description: agent.description,
        model: agent.model,
        tools: agent.toolIds || []
      }));

      res.json({ agents });
    } catch (error) {
      console.error('List agents error:', error);
      res.status(500).json({ error: 'Failed to list agents' });
    }
  }

  async setAgentTools(req: Request, res: Response) {
    // Agent tools are now managed via DEFAULT_AGENTS configuration
    // This endpoint is deprecated - return success for backward compatibility
    res.json({ success: true });
  }

  async removeAgentTools(req: Request, res: Response) {
    // Agent tools are now managed via DEFAULT_AGENTS configuration
    // This endpoint is deprecated - return success for backward compatibility
    res.json({ success: true });
  }

  async getToolsForAgent(req: Request, res: Response) {
    try {
      const { agentId } = req.params;

      // Use the getAgent method to get configuration with DEFAULT_AGENTS fallback
      const agentConfig = await this.getAgent(agentId);
      if (!agentConfig) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      let tools = this.toolRegistry.getAllTools();

      // Apply agent filter using the agent configuration
      const agenttoolIds = agentConfig.toolIds;
      tools = tools.filter(tool => agenttoolIds.includes(tool.id as any));

      res.json({ tools });
    } catch (error) {
      console.error('List tools error:', error);
      res.status(500).json({ error: 'Failed to list tools' });
    }
  }
}
