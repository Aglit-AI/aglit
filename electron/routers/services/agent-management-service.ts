import { Request, Response } from 'express';

import {
  UpdatedChatContext,
  CallToolRequest,
  CallToolResult,
  CallToolResultChunk,
  TextContent,
  JSONRPCResponse
} from '../../../shared/types/api.js';
import { AgentConfig, ToolName } from '../../../shared/types/agent-types.js';
import { ToolRegistry } from '../../tools/tool-registry.js';

// Helper function to get tool context with fallback to default
const getToolContext = (toolName: string, agentContexts?: Record<string, string>): string => {
  return agentContexts?.[toolName] || `Use the ${toolName} tool`;
};

export class AgentManagementService {
  private defaultAgents: AgentConfig[] = [
    {
      id: 'executive-assistant-default',
      name: 'Executive Assistant',
      description:
        'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You write professional summaries and emails. You are familiar with markdown rendering for displaying things easily to people',
      model: 'qwen3:4b-instruct',
      toolIds: [
        'google_drive_list',
        'google_drive_read_file',
        'gmail_list_messages',
        'gmail_send_message',
      ],
      contextsByTool: {},
      autoExecuteTools: {
        google_drive_list: true,
        google_drive_read_file: true,
        gmail_list_messages: true,
        gmail_send_message: false, // Email sending requires approval
      },
    },
    {
      id: 'browser-explorer',
      name: 'Browser Explorer',
      description:
        'You are a web browsing and research specialist powered by BrowserMCP. You can navigate websites, extract information, fill forms, perform searches, and conduct comprehensive web research using your existing browser profile. You help users interact with any website and gather information from the web efficiently.',
      model: 'qwen3:4b-instruct',
      toolIds: [
        'browse_website',
        'get_interactable_elements',
        'get_page_structure',
        'click_element',
        'type_text',
        'wait_for_element',
        'screenshot',
        'get_network_logs',
        'get_console_logs',
        'get_network_log_details',
        'close_browser_mcp',
      ],
      contextsByTool: {},
      autoExecuteTools: {
        browse_website: true, // Auto-execute website browsing
        get_interactable_elements: true, // Auto-execute element discovery
        get_page_structure: true, // Auto-execute page analysis
        click_element: true, // Auto-execute element clicking
        type_text: true, // Auto-execute text input
        wait_for_element: true, // Auto-execute element waiting
        screenshot: true, // Auto-execute screenshot capture
        get_network_logs: true, // Auto-execute network logging
        get_console_logs: true, // Auto-execute console logging
        get_network_log_details: true, // Auto-execute network log analysis
        close_browser_mcp: true, // Auto-execute session closing
      },
    },
    {
      id: 'agent-builder',
      name: 'Agent Builder',
      description:
        'You are an advanced agent builder specialist with active testing capabilities. Your role is to help users design, improve, and validate AI agents through hands-on analysis and testing. You actively test integrations before recommending them by using execute_tool to validate that tools work correctly with real parameters. You can discover tools using list_tool_names, get detailed schemas with get_tool_details, create new agents with create_agent, update existing agents with update_agent, and generate custom MCP tools with create_tool. You have full browser automation access to learn from network requests, user interactions, and workflows to create sophisticated automation tools. Always validate your recommendations through active testing rather than theoretical analysis.',
      model: 'qwen3:4b-instruct',
      toolIds: [
        // Core system tools
        'get_system_prompt',
        'conversation_complete',
        'conversation_failed',
        'prompt_user',
        // Tool discovery and analysis tools
        'list_tool_names',
        'get_tool_details',
        // Meta tool for active testing
        'execute_tool',
        // Agent management tools
        'create_agent',
        'update_agent',
        // Custom tool generation
        'create_tool',
        // Browser automation tools for learning workflows
        'browse_website',
        'get_interactable_elements',
        'get_page_structure',
        'click_element',
        'type_text',
        'wait_for_element',
        'screenshot',
        'get_network_logs',
        'get_console_logs',
        'get_network_log_details',
        'close_browser_mcp',
      ],
      contextsByTool: {},
      autoExecuteTools: {
        get_system_prompt: true,
        conversation_complete: true,
        conversation_failed: true,
        prompt_user: true,
        list_tool_names: true,
        get_tool_details: true,
        execute_tool: true,
        create_agent: true,
        update_agent: true,
        create_tool: true,
        // Browser tools for active workflow learning
        browse_website: true,
        get_interactable_elements: true,
        get_page_structure: true,
        click_element: true,
        type_text: true,
        wait_for_element: true,
        screenshot: true,
        get_network_logs: true,
        get_console_logs: true,
        get_network_log_details: true,
        close_browser_mcp: true,
      },
    },
  ];

  constructor(private toolRegistry: ToolRegistry) { }

  private getDefaultAgent(agentId: string) {
    return this.defaultAgents.find(agent => agent.id === agentId);
  }

  // Get all agents
  async getAllAgents(): Promise<AgentConfig[]> {
    // TODO: Also load user-created agents from database
    return this.defaultAgents;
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

  // Create a new agent configuration
  async createAgent(agentConfig: Omit<AgentConfig, 'id'> & { id?: string }): Promise<AgentConfig> {
    const agentId = agentConfig.id || `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    const newAgent: AgentConfig = {
      ...agentConfig,
      id: agentId,
      contextsByTool: agentConfig.contextsByTool || {},
      autoExecuteTools: agentConfig.autoExecuteTools || {}
    };

    // Validate the agent configuration
    const validationResult = await this.validateAgentConfig(newAgent);
    if (!validationResult.isValid) {
      throw new Error(`Agent validation failed: ${validationResult.errors.join(', ')}`);
    }

    // TODO: Save to persistent storage (database/file system)
    // For now, we'll just return the validated configuration
    console.log('🔧 [AGENT-MANAGEMENT] Created agent:', { agentId, name: newAgent.name });
    
    return newAgent;
  }

  // Update an existing agent configuration
  async updateAgent(agentId: string, updates: Partial<AgentConfig>): Promise<AgentConfig> {
    const existingAgent = await this.getAgent(agentId);
    if (!existingAgent) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    // Apply updates while preserving the ID
    const updatedAgent: AgentConfig = {
      ...existingAgent,
      ...updates,
      id: agentId // Always preserve the original ID
    };

    // Validate the updated configuration
    const validationResult = await this.validateAgentConfig(updatedAgent);
    if (!validationResult.isValid) {
      throw new Error(`Agent update validation failed: ${validationResult.errors.join(', ')}`);
    }

    // TODO: Save to persistent storage (database/file system)
    console.log('🔧 [AGENT-MANAGEMENT] Updated agent:', { agentId, updates: Object.keys(updates) });
    
    return updatedAgent;
  }

  // Delete an agent configuration
  async deleteAgent(agentId: string): Promise<boolean> {
    // Prevent deletion of default agents
    const isDefaultAgent = this.getDefaultAgent(agentId) !== undefined;
    if (isDefaultAgent) {
      throw new Error(`Cannot delete default agent: ${agentId}`);
    }

    // TODO: Remove from persistent storage (database/file system)
    console.log('🔧 [AGENT-MANAGEMENT] Deleted agent:', { agentId });
    
    return true;
  }

  // Validate agent configuration
  async validateAgentConfig(agentConfig: AgentConfig): Promise<{
    isValid: boolean;
    errors: string[];
    warnings: string[];
  }> {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Basic required fields validation
    if (!agentConfig.id || agentConfig.id.trim() === '') {
      errors.push('Agent ID is required');
    }

    if (!agentConfig.name || agentConfig.name.trim() === '') {
      errors.push('Agent name is required');
    }

    if (!agentConfig.description || agentConfig.description.trim() === '') {
      errors.push('Agent description is required');
    }

    if (!Array.isArray(agentConfig.toolIds)) {
      errors.push('toolIds must be an array');
    } else if (agentConfig.toolIds.length === 0) {
      warnings.push('Agent has no tools configured');
    }

    // Validate tool IDs exist in registry
    if (Array.isArray(agentConfig.toolIds)) {
      const invalidToolIds: string[] = [];
      for (const toolId of agentConfig.toolIds) {
        const tool = this.toolRegistry.getTool(toolId);
        if (!tool) {
          invalidToolIds.push(toolId);
        }
      }
      if (invalidToolIds.length > 0) {
        errors.push(`Invalid tool IDs: ${invalidToolIds.join(', ')}`);
      }
    }

    // Validate model (basic check for now)
    if (!agentConfig.model || agentConfig.model.trim() === '') {
      warnings.push('No model specified, will use default');
    }

    // Validate autoExecuteTools configuration
    if (agentConfig.autoExecuteTools) {
      for (const [toolId, autoExecute] of Object.entries(agentConfig.autoExecuteTools)) {
        if (!agentConfig.toolIds.includes(toolId)) {
          warnings.push(`autoExecuteTools contains tool '${toolId}' not in toolIds`);
        }
        if (typeof autoExecute !== 'boolean') {
          errors.push(`autoExecuteTools.${toolId} must be boolean`);
        }
      }
    }

    // Validate contextsByTool configuration
    if (agentConfig.contextsByTool) {
      for (const [toolId, context] of Object.entries(agentConfig.contextsByTool)) {
        if (!agentConfig.toolIds.includes(toolId)) {
          warnings.push(`contextsByTool contains tool '${toolId}' not in toolIds`);
        }
        if (typeof context !== 'string') {
          errors.push(`contextsByTool.${toolId} must be string`);
        }
      }
    }

    console.log('🔧 [AGENT-MANAGEMENT] Validated agent config:', { 
      agentId: agentConfig.id,
      isValid: errors.length === 0,
      errorCount: errors.length,
      warningCount: warnings.length
    });

    return {
      isValid: errors.length === 0,
      errors,
      warnings
    };
  }

  // Get agent validation status
  async getAgentValidation(agentId: string): Promise<{
    isValid: boolean;
    errors: string[];
    warnings: string[];
  } | null> {
    const agent = await this.getAgent(agentId);
    if (!agent) {
      return null;
    }
    return this.validateAgentConfig(agent);
  }

  // Clone an existing agent
  async cloneAgent(sourceAgentId: string, newName: string, newDescription?: string): Promise<AgentConfig> {
    const sourceAgent = await this.getAgent(sourceAgentId);
    if (!sourceAgent) {
      throw new Error(`Source agent not found: ${sourceAgentId}`);
    }

    const clonedAgent = await this.createAgent({
      name: newName,
      description: newDescription || `Cloned from ${sourceAgent.name}`,
      model: sourceAgent.model,
      toolIds: [...sourceAgent.toolIds], // Create a copy of the array
      contextsByTool: { ...sourceAgent.contextsByTool }, // Create a copy of the object
      autoExecuteTools: { ...sourceAgent.autoExecuteTools } // Create a copy of the object
    });

    console.log('🔧 [AGENT-MANAGEMENT] Cloned agent:', { 
      sourceAgentId, 
      newAgentId: clonedAgent.id, 
      newName 
    });

    return clonedAgent;
  }

  // Streaming version of executeAgentTool for real-time updates
  async executeAgentToolStreaming(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      const { toolName, arguments: args, userId, chatId } = req.body;

      // Parameters now properly extracted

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
      if (!hasStaticAccess && toolExists) {
        // Define agents that have dynamic tool access
        const agentsWithDynamicAccess = ['browser-explorer'];
        
        if (!agentsWithDynamicAccess.includes(agentId)) {
          res.status(403).json({
            error: `Agent ${agentId} does not have access to tool: ${toolName}`,
            availableTools: agenttoolIds,
          });
          return;
        }
        
        // Browser Explorer has access to dynamically loaded tools that match its purpose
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
        // Execute the tool without streaming support using typed method
        const result = await this.toolRegistry.executeToolTyped({
          name: toolName,
          arguments: args,
          context: {
            userId,
            chatId,
            agentId
          }
        });

        const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);
        console.log(`🔧 [TOOL RESULT] Tool ${toolName}: ${resultSizeKB}KB, isError: ${result?.isError}, hasContent: ${!!result?.content}`);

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
        // Define agents that have dynamic tool access
        const agentsWithDynamicAccess = ['browser-explorer'];
        
        if (!agentsWithDynamicAccess.includes(agentId)) {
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
        
        // Browser Explorer has access to dynamically loaded tools that match its purpose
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
          // Execute tool with streaming callback using typed method
          const result = await this.toolRegistry.executeToolTyped({
            name: toolName,
            arguments: args,
            context: {
              userId,
              chatId,
              agentId,
              streamUpdate: (type: string, data: any) => {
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
            }
          });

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
        // Non-streaming execution using typed method
        const result = await this.toolRegistry.executeToolTyped({
          name: toolName,
          arguments: args,
          context: {
            userId,
            chatId,
            agentId
          }
        });

        const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);
        console.log(`🔧 [TOOL RESULT] Tool ${toolName}: ${resultSizeKB}KB, isError: ${result?.isError}, hasContent: ${!!result?.content}`);

        // Result should already be in MCP format
        const mcpResult: CallToolResult = result;

        // updatedContext handling removed - no longer needed in _meta response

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
}
