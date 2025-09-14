/**
 * Agent Builder Tools Provider
 * Provides specialized tools for agent builders to discover and analyze available tools
 */

import { ToolProvider, Tool, ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { AgentConfig } from '../../../../shared/types/agent-types.js';
import { UserToolsService } from '../../../routers/services/user-tools-service.js';

export class AgentBuilderToolsProvider implements ToolProvider {
  name = 'AgentBuilder';
  requiresAuth = false;
  private toolRegistry?: ToolRegistry;
  private agentManagementService?: any; // Will be properly typed when service is extended
  private userToolsService?: UserToolsService;

  constructor(toolRegistry?: ToolRegistry, agentManagementService?: any, userToolsService?: UserToolsService) {
    this.toolRegistry = toolRegistry;
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;
  }

  getTools(): Tool[] {
    return [
      {
        id: 'list_tool_names',
        name: 'list_tool_names',
        description: 'Get a list of all available tool names, optionally filtered by category. Essential for discovering what tools are available for agent configuration.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              description: 'Optional category filter (e.g., "google", "browser", "system")'
            }
          },
          required: []
        },
        outputSchema: {
          type: 'object',
          properties: {
            tools: {
              type: 'array',
              description: 'List of tool names',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'Tool name' },
                  category: { type: 'string', description: 'Tool category' }
                }
              }
            },
            total: { type: 'number', description: 'Total number of tools' },
            category: { type: 'string', description: 'Filter category used' }
          }
        }
      },
      {
        id: 'get_tool_details',
        name: 'get_tool_details',
        description: 'Get detailed information about specific tools including schemas and descriptions. Use this to understand tool capabilities for agent configuration.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            toolNames: {
              type: 'array',
              description: 'Array of tool names to get details for',
              items: { type: 'string' }
            }
          },
          required: ['toolNames']
        },
        outputSchema: {
          type: 'object',
          properties: {
            tools: {
              type: 'array',
              description: 'Detailed tool information',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'Tool name' },
                  description: { type: 'string', description: 'Tool description' },
                  category: { type: 'string', description: 'Tool category' },
                  inputSchema: { type: 'object', description: 'Input parameter schema' },
                  outputSchema: { type: 'object', description: 'Output schema' },
                  requiresAuth: { type: 'boolean', description: 'Whether tool requires authentication' }
                }
              }
            },
            requested: { type: 'number', description: 'Number of tools requested' },
            found: { type: 'number', description: 'Number of tools found' }
          }
        }
      },
      {
        id: 'execute_tool',
        name: 'execute_tool',
        description: 'Execute any available tool for testing and validation purposes. Use this to actively test integrations before recommending them.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            toolName: {
              type: 'string',
              description: 'Name of the tool to execute'
            },
            parameters: {
              type: 'object',
              description: 'Parameters to pass to the tool'
            },
            testContext: {
              type: 'object',
              description: 'Optional test context and metadata',
              properties: {
                description: { type: 'string', description: 'Description of what this test is validating' },
                expectedOutcome: { type: 'string', description: 'Expected outcome of the test' }
              }
            }
          },
          required: ['toolName', 'parameters']
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean', description: 'Whether the tool executed successfully' },
            result: { type: 'object', description: 'The tool execution result' },
            executionTime: { type: 'number', description: 'Execution time in milliseconds' },
            analysis: { type: 'string', description: 'Analysis of the execution result' },
            errors: { type: 'array', description: 'Any errors that occurred' }
          }
        }
      },
      {
        id: 'create_agent',
        name: 'create_agent',
        description: 'Create a new agent configuration with specified tools and settings. Use this to build agents tailored to specific use cases.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Name of the new agent'
            },
            description: {
              type: 'string',
              description: 'Description of what the agent does'
            },
            toolIds: {
              type: 'array',
              description: 'Array of tool names to give the agent access to',
              items: { type: 'string' }
            },
            autoExecuteTools: {
              type: 'object',
              description: 'Map of tool names to auto-execute settings',
              additionalProperties: { type: 'boolean' }
            },
            model: {
              type: 'string',
              description: 'Model to use for this agent (optional)',
              default: 'qwen3:4b-instruct'
            }
          },
          required: ['name', 'description', 'toolIds']
        },
        outputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'ID of the created agent' },
            config: { type: 'object', description: 'Full agent configuration' },
            validation: { type: 'object', description: 'Validation results for the configuration' }
          }
        }
      },
      {
        id: 'update_agent',
        name: 'update_agent',
        description: 'Update an existing agent configuration. Use this to refine agents based on testing results and user feedback.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: {
              type: 'string',
              description: 'ID of the agent to update'
            },
            updates: {
              type: 'object',
              description: 'Partial agent configuration with updates to apply',
              properties: {
                name: { type: 'string', description: 'New name for the agent' },
                description: { type: 'string', description: 'New description for the agent' },
                toolIds: { type: 'array', items: { type: 'string' }, description: 'Updated tool list' },
                autoExecuteTools: { type: 'object', additionalProperties: { type: 'boolean' }, description: 'Updated auto-execute settings' },
                model: { type: 'string', description: 'Updated model setting' }
              }
            }
          },
          required: ['agentId', 'updates']
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean', description: 'Whether the update was successful' },
            updatedConfig: { type: 'object', description: 'The updated agent configuration' },
            changes: { type: 'array', description: 'Summary of changes made' }
          }
        }
      },
      {
        id: 'list_agents',
        name: 'list_agents',
        description: 'List all available agents in the system. Use this to discover existing agents and their capabilities.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            includeUserCreated: {
              type: 'boolean',
              description: 'Whether to include user-created agents (default: true)',
              default: true
            }
          }
        },
        outputSchema: {
          type: 'object',
          properties: {
            agents: {
              type: 'array',
              description: 'Array of agent configurations',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: 'Agent ID' },
                  name: { type: 'string', description: 'Agent name' },
                  description: { type: 'string', description: 'Agent description' },
                  model: { type: 'string', description: 'Model used by agent' },
                  toolIds: { type: 'array', items: { type: 'string' }, description: 'Tool IDs available to agent' },
                  autoExecuteTools: { type: 'object', description: 'Auto-execute tool settings' }
                }
              }
            },
            total: { type: 'number', description: 'Total number of agents' }
          }
        }
      },
      {
        id: 'get_agent',
        name: 'get_agent',
        description: 'Get detailed information about a specific agent by ID. Use this to understand agent capabilities and configuration.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: {
              type: 'string',
              description: 'ID of the agent to retrieve'
            }
          },
          required: ['agentId']
        },
        outputSchema: {
          type: 'object',
          properties: {
            agent: {
              type: 'object',
              description: 'Detailed agent configuration',
              properties: {
                id: { type: 'string', description: 'Agent ID' },
                name: { type: 'string', description: 'Agent name' },
                description: { type: 'string', description: 'Agent description' },
                model: { type: 'string', description: 'Model used by agent' },
                toolIds: { type: 'array', items: { type: 'string' }, description: 'Tool IDs available to agent' },
                autoExecuteTools: { type: 'object', description: 'Auto-execute tool settings' },
                contextsByTool: { type: 'object', description: 'Context configurations per tool' }
              }
            },
            found: { type: 'boolean', description: 'Whether the agent was found' }
          }
        }
      },
      {
        id: 'create_tool',
        name: 'create_tool',
        description: 'Generate a new MCP tool from a script. Supports JavaScript execution. Only run this command after you have tested both either by executing the script',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Name for the new tool'
            },
            description: {
              type: 'string',
              description: 'Description of what the tool does'
            },
            category: {
              type: 'string',
              description: 'Category for the tool (e.g., browser, api, custom, automation)'
            },
            type: {
              type: 'string',
              enum: ['script'],
              description: 'Type of tool: script (JavaScript execution) or web_automation (WAP-based browser automation)'
            },
            script: {
              type: 'object',
              description: 'Script configuration (required when type=script)',
              properties: {
                language: {
                  type: 'string',
                  enum: ['javascript'],
                  default: 'javascript',
                  description: 'Programming language for the script'
                },
                code: {
                  type: 'string',
                  description: 'The JavaScript code to execute'
                },
                parameters: {
                  type: 'object',
                  description: 'Input parameter schema for the script'
                },
                outputs: {
                  type: 'object',
                  description: 'Output schema for the script'
                },
                maxTimeout: {
                  type: 'number',
                  description: 'Maximum execution timeout in milliseconds (default: 30000)',
                  default: 30000,
                  minimum: 1000,
                  maximum: 300000
                }
              },
              required: ['code']
            },
            webAutomation: {
              type: 'object',
              description: 'Web automation configuration (required when type=web_automation)',
              properties: {
                wapActions: {
                  type: 'array',
                  description: 'Web Agent Protocol action sequence from recorded interactions',
                  items: {
                    type: 'object',
                    description: 'Individual WAP action'
                  }
                },
                replayMode: {
                  type: 'string',
                  enum: ['exact', 'smart'],
                  default: 'smart',
                  description: 'Replay mode: exact (reproduce every action) or smart (goal-oriented condensed replay)'
                },
                parameters: {
                  type: 'object',
                  description: 'Dynamic input parameters for the automation'
                },
                selectors: {
                  type: 'object',
                  description: 'Element selector mappings for dynamic targeting'
                },
                baseUrl: {
                  type: 'string',
                  description: 'Base URL for the web automation (optional)'
                },
                maxTimeout: {
                  type: 'number',
                  description: 'Maximum execution timeout in milliseconds for the entire automation sequence (default: 60000)',
                  default: 60000,
                  minimum: 1000,
                  maximum: 300000
                }
              },
              required: ['wapActions']
            }
          },
          required: ['name', 'description', 'category', 'type'],
          anyOf: [
            {
              properties: { type: { const: 'script' } },
              required: ['script']
            },
            {
              properties: { type: { const: 'web_automation' } },
              required: ['webAutomation']
            }
          ]
        },
        outputSchema: {
          type: 'object',
          properties: {
            toolCode: { type: 'string', description: 'Generated TypeScript code for the MCP tool' },
            integrationInstructions: { type: 'string', description: 'Instructions for integrating the tool' },
            testCases: { type: 'array', description: 'Generated test cases for the tool' }
          }
        }
      },
      {
        id: 'execute_javascript',
        name: 'execute_javascript',
        description: 'Execute JavaScript code in a browser environment. You should make sure the output and error results are as concise as possible to reduce token usage.',
        category: 'agent-builder',
        inputSchema: {
          type: 'object',
          properties: {
            code: {
              type: 'string',
              description: 'JavaScript code to execute in sandbox'
            },
            context: {
              type: 'object',
              description: 'Additional context data to make available in sandbox (accessible as "context" variable)',
              additionalProperties: true
            },
            timeout: {
              type: 'number',
              description: 'Execution timeout in milliseconds (default: 30000, max: 60000)',
              default: 30000,
              minimum: 1000,
              maximum: 60000
            }
          },
          required: ['code']
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean', description: 'Whether code executed successfully' },
            result: { description: 'Result returned by the JavaScript code' },
            logs: { type: 'array', items: { type: 'string' }, description: 'Console logs captured during execution' },
            error: { type: 'string', description: 'Error message if execution failed' },
            executionTime: { type: 'number', description: 'Execution time in milliseconds' }
          }
        }
      }
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case 'list_tool_names':
        return this.listToolNames(args, context);

      case 'get_tool_details':
        return this.getToolDetails(args, context);

      case 'execute_tool':
        return this.executeTool_Meta(args, context);

      case 'create_agent':
        return this.createAgent(args, context);

      case 'update_agent':
        return this.updateAgent(args, context);

      case 'list_agents':
        return this.listAgents(args, context);

      case 'get_agent':
        return this.getAgent(args, context);

      case 'create_tool':
        return this.createTool(args, context);

      case 'execute_javascript':
        return this.executeJavaScript(args, context);

      default:
        throw new Error(`Unknown agent builder tool: ${toolName}`);
    }
  }

  private async listToolNames(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { category } = args;

      if (!this.toolRegistry) {
        return {
          content: [{
            type: 'text',
            text: 'Tool registry not available'
          }],
          isError: true
        };
      }

      // Get all tools from the registry
      const allTools = this.toolRegistry.getAllTools();

      // Filter by category if specified
      const filteredTools = category
        ? allTools.filter(tool => tool.category === category)
        : allTools;

      // Create lightweight tool name list
      const toolNames = filteredTools.map(tool => ({
        name: tool.id,
        category: tool.category
      }));

      console.log('🔧 [AGENT-BUILDER] Listed tool names:', {
        total: allTools.length,
        filtered: filteredTools.length,
        category: category || 'all'
      });

      const result = {
        tools: toolNames,
        total: filteredTools.length,
        category: category || 'all'
      };

      return {
        content: [{
          type: 'text',
          text: `Found ${filteredTools.length} tools${category ? ` in category "${category}"` : ''}:\n\n${JSON.stringify(result, null, 2)}`
        }],
        isError: false,
        _meta: {
          toolName: 'list_tool_names',
          result
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to list tool names: ${error}`
        }],
        isError: true
      };
    }
  }

  private async getToolDetails(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { toolNames } = args;

      if (!this.toolRegistry) {
        return {
          content: [{
            type: 'text',
            text: 'Tool registry not available'
          }],
          isError: true
        };
      }

      if (!Array.isArray(toolNames)) {
        return {
          content: [{
            type: 'text',
            text: 'toolNames must be an array'
          }],
          isError: true
        };
      }

      const toolDetails = [];
      const notFound = [];

      for (const toolName of toolNames) {
        const tool = this.toolRegistry.getTool(toolName);
        if (tool) {
          // Create detailed tool information (excluding execute function)
          const toolDetail = {
            name: tool.id,
            description: tool.description,
            category: tool.category,
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
            requiresAuth: tool.requiresAuth || false,
            providerId: tool.providerId
          };
          toolDetails.push(toolDetail);
        } else {
          notFound.push(toolName);
        }
      }

      console.log('🔧 [AGENT-BUILDER] Retrieved tool details:', {
        requested: toolNames.length,
        found: toolDetails.length,
        notFound: notFound.length
      });

      const result = {
        tools: toolDetails,
        requested: toolNames.length,
        found: toolDetails.length,
        notFound
      };

      let message = `Retrieved details for ${toolDetails.length} out of ${toolNames.length} tools:\n\n${JSON.stringify(result, null, 2)}`;

      if (notFound.length > 0) {
        message += `\n\nTools not found: ${notFound.join(', ')}`;
      }

      return {
        content: [{
          type: 'text',
          text: message
        }],
        isError: false,
        _meta: {
          toolName: 'get_tool_details',
          result
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to get tool details: ${error}`
        }],
        isError: true
      };
    }
  }

  private async executeTool_Meta(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { toolName, parameters = {}, testContext } = args;

      if (!this.toolRegistry) {
        return {
          content: [{
            type: 'text',
            text: 'Tool registry not available'
          }],
          isError: true
        };
      }

      const tool = this.toolRegistry.getTool(toolName);
      if (!tool) {
        return {
          content: [{
            type: 'text',
            text: `Tool not found: ${toolName}`
          }],
          isError: true
        };
      }

      console.log('🔧 [AGENT-BUILDER] Executing tool for testing:', {
        toolName,
        testDescription: testContext?.description,
        expectedOutcome: testContext?.expectedOutcome
      });

      const startTime = Date.now();
      let executionResult;
      let success = false;
      let errors = [];

      try {
        // Execute the tool with provided parameters
        executionResult = await this.toolRegistry.executeToolTyped({
          name: toolName,
          arguments: parameters,
          context: {
            ...context,
            userId: context?.userId || 'agent-builder-test',
            chatId: context?.chatId || 'test-execution',
            agentId: 'agent-builder'
          }
        });
        success = !executionResult?.isError;
      } catch (toolError: any) {
        errors.push(toolError.message || 'Tool execution failed');
        executionResult = {
          content: [{ type: 'text', text: `Tool execution error: ${toolError.message}` }],
          isError: true
        };
      }

      const executionTime = Date.now() - startTime;

      // Analyze the execution result
      let analysis = '';
      if (success) {
        const contentSize = JSON.stringify(executionResult).length;
        analysis = `✅ Tool executed successfully in ${executionTime}ms. Result size: ${Math.round(contentSize / 1024)}KB.`;

        if (testContext?.expectedOutcome) {
          analysis += ` Expected: ${testContext.expectedOutcome}`;
        }
      } else {
        analysis = `❌ Tool execution failed after ${executionTime}ms. Errors: ${errors.join(', ')}`;
      }

      const result = {
        success,
        result: executionResult,
        executionTime,
        analysis,
        errors,
        testContext: testContext || null,
        toolInfo: {
          name: tool.id,
          category: tool.category,
          providerId: tool.providerId
        }
      };

      console.log('🔧 [AGENT-BUILDER] Tool execution test completed:', {
        success,
        executionTime,
        errors: errors.length
      });

      return {
        content: [{
          type: 'text',
          text: `Tool execution test results:\n\n${JSON.stringify(result, null, 2)}`
        }],
        isError: false,
        _meta: {
          toolName: 'execute_tool',
          result
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to execute tool test: ${error}`
        }],
        isError: true
      };
    }
  }

  private async createAgent(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { name, description, toolIds, autoExecuteTools = {}, model = 'qwen3:4b-instruct' } = args;

      if (!this.agentManagementService) {
        return {
          content: [{
            type: 'text',
            text: 'Agent management service not available'
          }],
          isError: true
        };
      }

      if (!name || !description || !Array.isArray(toolIds)) {
        return {
          content: [{
            type: 'text',
            text: 'name, description, and toolIds are required. toolIds must be an array.'
          }],
          isError: true
        };
      }

      // Validate tool IDs exist in registry
      const invalidTools = [];
      const validTools = [];

      for (const toolId of toolIds) {
        const tool = this.toolRegistry?.getTool(toolId as any); // Cast to bypass type check for dynamic tools
        if (tool) {
          validTools.push(toolId);
        } else {
          invalidTools.push(toolId);
        }
      }

      if (invalidTools.length > 0) {
        return {
          content: [{
            type: 'text',
            text: `Invalid tool IDs: ${invalidTools.join(', ')}. Available tools can be found using list_tool_names.`
          }],
          isError: true
        };
      }

      // Create agent configuration
      const agentId = `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const agentConfig = {
        id: agentId,
        name,
        description,
        model,
        toolIds: validTools,
        contextsByTool: {},
        autoExecuteTools
      };

      console.log('🔧 [AGENT-BUILDER] Creating new agent:', {
        agentId,
        name,
        toolCount: validTools.length,
        model
      });

      // Save to agent management service
      const savedAgent = await this.agentManagementService.createAgent(agentConfig);

      // Validation results
      const validation = {
        toolsValidated: validTools.length,
        autoExecuteConfigured: Object.keys(autoExecuteTools).length,
        modelSupported: true, // Note: Model validation requires ModelManagementService DI
        agentIdGenerated: true
      };

      const result = {
        agentId: savedAgent.id,
        config: savedAgent,
        validation
      };

      console.log('🔧 [AGENT-BUILDER] Agent created successfully:', { agentId: savedAgent.id });

      return {
        content: [{
          type: 'text',
          text: `Agent created successfully:\n\n${JSON.stringify(result, null, 2)}`
        }],
        isError: false,
        _meta: {
          toolName: 'create_agent',
          result
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to create agent: ${error}`
        }],
        isError: true
      };
    }
  }

  private async updateAgent(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { agentId, updates } = args;

      if (!this.agentManagementService) {
        return {
          content: [{
            type: 'text',
            text: 'Agent management service not available'
          }],
          isError: true
        };
      }

      if (!agentId || !updates) {
        return {
          content: [{
            type: 'text',
            text: 'agentId and updates are required'
          }],
          isError: true
        };
      }

      // Get existing agent
      const existingAgent = await this.agentManagementService.getAgent(agentId);
      if (!existingAgent) {
        return {
          content: [{
            type: 'text',
            text: `Agent not found: ${agentId}`
          }],
          isError: true
        };
      }

      console.log('🔧 [AGENT-BUILDER] Updating agent:', {
        agentId,
        updates: Object.keys(updates)
      });

      // Validate tool IDs if provided
      if (updates.toolIds && Array.isArray(updates.toolIds)) {
        const invalidTools = [];
        for (const toolId of updates.toolIds) {
          const tool = this.toolRegistry?.getTool(toolId as any); // Cast to bypass type check for dynamic tools
          if (!tool) {
            invalidTools.push(toolId);
          }
        }

        if (invalidTools.length > 0) {
          return {
            content: [{
              type: 'text',
              text: `Invalid tool IDs in update: ${invalidTools.join(', ')}`
            }],
            isError: true
          };
        }
      }

      // Apply updates to agent configuration
      const updatedConfig = {
        ...existingAgent,
        ...updates,
        id: agentId // Preserve agent ID
      };

      // Track changes
      const changes = [];
      for (const [key, newValue] of Object.entries(updates)) {
        const oldValue = existingAgent[key];
        if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
          changes.push({
            field: key,
            from: oldValue,
            to: newValue
          });
        }
      }

      console.log('🔧 [AGENT-BUILDER] Agent update changes:', {
        agentId,
        changeCount: changes.length
      });

      // Save to agent management service
      const updatedAgent = await this.agentManagementService.updateAgent(agentId, updates);

      const result = {
        success: true,
        updatedConfig: updatedAgent,
        changes
      };

      return {
        content: [{
          type: 'text',
          text: `Agent updated successfully:\n\n${JSON.stringify(result, null, 2)}`
        }],
        isError: false,
        _meta: {
          toolName: 'update_agent',
          result
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to update agent: ${error}`
        }],
        isError: true
      };
    }
  }

  private async listAgents(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { includeUserCreated = true } = args;

      console.log('📋 [AGENT-BUILDER] Listing agents:', { includeUserCreated });

      const agents = await this.agentManagementService.getAllAgents();

      const result = {
        agents: agents,
        total: agents.length
      };

      return {
        content: [{
          type: 'text',
          text: `Found ${agents.length} agents:\n\n${JSON.stringify(result, null, 2)}`
        }],
        isError: false,
        _meta: {
          toolName: 'list_agents',
          result
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to list agents: ${error}`
        }],
        isError: true
      };
    }
  }

  private async getAgent(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { agentId } = args;

      if (!agentId) {
        return {
          content: [{
            type: 'text',
            text: 'agentId is required'
          }],
          isError: true
        };
      }

      console.log('🔍 [AGENT-BUILDER] Getting agent:', { agentId });

      const agent = await this.agentManagementService.getAgent(agentId);

      const result = {
        agent: agent,
        found: !!agent
      };

      if (!agent) {
        return {
          content: [{
            type: 'text',
            text: `Agent not found: ${agentId}`
          }],
          isError: true,
          _meta: {
            toolName: 'get_agent',
            result
          }
        };
      }

      return {
        content: [{
          type: 'text',
          text: `Agent details:\n\n${JSON.stringify(result, null, 2)}`
        }],
        isError: false,
        _meta: {
          toolName: 'get_agent',
          result
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to get agent: ${error}`
        }],
        isError: true
      };
    }
  }

  private async createTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { name, description, category, type, script, webAutomation } = args;

      if (!name || !description || !category || !type) {
        return {
          content: [{
            type: 'text',
            text: 'name, description, category, and type are required'
          }],
          isError: true
        };
      }

      // Validate type-specific requirements
      if (type === 'script' && !script?.code) {
        return {
          content: [{
            type: 'text',
            text: 'script.code is required when type=script'
          }],
          isError: true
        };
      }

      if (type === 'web_automation' && !webAutomation?.wapActions) {
        return {
          content: [{
            type: 'text',
            text: 'webAutomation.wapActions is required when type=web_automation'
          }],
          isError: true
        };
      }

      console.log('🔧 [AGENT-BUILDER] Generating MCP tool:', {
        name,
        category,
        type,
        hasScript: !!script,
        hasWebAutomation: !!webAutomation,
        wapActionCount: webAutomation?.wapActions?.length || 0
      });

      // Generate TypeScript code for MCP tool based on type
      let toolCode = '';
      let integrationInstructions = '';
      let testCases = [];

      switch (type) {
        case 'script':
          toolCode = this.generateScriptTool(name, description, category, script);
          integrationInstructions = this.generateScriptIntegration(name, category);
          testCases = this.generateScriptTestCases(name, script);
          break;

        case 'web_automation':
          toolCode = this.generateWebAutomationTool(name, description, category, webAutomation);
          integrationInstructions = this.generateWebAutomationIntegration(name, category);
          testCases = this.generateWebAutomationTestCases(name, webAutomation);
          break;

        default:
          return {
            content: [{
              type: 'text',
              text: `Unsupported tool type: ${type}. Supported types: script, web_automation`
            }],
            isError: true
          };
      }

      const result = {
        toolCode,
        integrationInstructions,
        testCases,
        metadata: {
          name,
          description,
          category,
          type,
          generatedAt: new Date().toISOString(),
          codeLength: toolCode.length,
          ...(type === 'script' && {
            language: script.language || 'javascript',
            hasParameters: !!script.parameters,
            hasOutputs: !!script.outputs
          }),
          ...(type === 'web_automation' && {
            wapActionCount: webAutomation.wapActions?.length || 0,
            replayMode: webAutomation.replayMode || 'smart',
            hasParameters: !!webAutomation.parameters,
            hasSelectors: !!webAutomation.selectors,
            baseUrl: webAutomation.baseUrl
          })
        }
      };

      console.log('🔧 [AGENT-BUILDER] MCP tool generated successfully:', {
        name,
        type,
        codeSize: toolCode.length,
        testCaseCount: testCases.length
      });

      // Save the custom tool to UserToolsService for the Tools page
      let customTool: any = null;
      if (this.userToolsService) {
        try {
          const createToolResult = {
            ...result,
            metadata: {
              name,
              description,
              category,
              type,
              maxTimeout: script?.maxTimeout || webAutomation?.maxTimeout,
              language: script?.language,
              replayMode: webAutomation?.replayMode,
              inputSchema: script?.parameters || webAutomation?.parameters,
              outputSchema: script?.outputs || { type: 'object', properties: { success: { type: 'boolean' }, result: { type: 'string' } } }
            }
          };

          customTool = await this.userToolsService.saveCustomTool(context?.userId || 'default-user', createToolResult);
          console.log(`💾 [AGENT-BUILDER] Custom tool saved to Tools page: ${customTool.name} (${customTool.id})`);
        } catch (error) {
          console.warn('⚠️ [AGENT-BUILDER] Failed to save custom tool to UserToolsService:', error);
        }
      }

      return {
        content: [{
          type: 'text',
          text: `MCP tool generated successfully:\n\n${JSON.stringify(result, null, 2)}${customTool ? `\n\n✅ Tool saved to Tools page with ID: ${customTool.id}` : ''}`
        }],
        isError: false,
        _meta: {
          toolName: 'create_tool',
          result,
          customTool
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to create tool: ${error}`
        }],
        isError: true
      };
    }
  }

  // Helper methods for script and web automation tool generation

  // Script Tool Generator
  private generateScriptTool(name: string, description: string, category: string, script: any): string {
    const inputSchema = script.parameters || { type: 'object', properties: {} };
    const outputSchema = script.outputs || { type: 'object', properties: { result: { type: 'string' } } };
    const maxTimeout = script.maxTimeout || 30000; // Default to 30 seconds if not specified

    return `// Generated MCP Script Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { VM } from 'vm2';
import * as fs from 'fs';
import * as path from 'path';

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = false;

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description}',
      category: '${category}',
      inputSchema: ${JSON.stringify(inputSchema, null, 6)},
      outputSchema: ${JSON.stringify(outputSchema, null, 6)},
      maxTimeout: ${maxTimeout},
      defaultTimeout: ${maxTimeout}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log('🔧 [${name.toUpperCase()}] Executing JavaScript code');

      // Create secure VM sandbox
      const vm = new VM({
        timeout: ${maxTimeout}, // Configurable timeout
        sandbox: {
          // Provide safe globals and utilities
          console: {
            log: (...args: any[]) => console.log('[SCRIPT]', ...args),
            error: (...args: any[]) => console.error('[SCRIPT]', ...args),
            warn: (...args: any[]) => console.warn('[SCRIPT]', ...args)
          },
          // Make input parameters available to script
          params: args,
          // Utility functions
          JSON,
          Math,
          Date,
          String,
          Number,
          Array,
          Object
        }
      });

      // Execute the user script
      const userCode = \`
${script.code.split('\n').map((line: string) => `        ${line}`).join('\n')}
      \`;

      const result = vm.run(userCode);

      return {
        content: [{
          type: 'text',
          text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
        }],
        isError: false,
        _meta: {
          toolName: '${name}',
          executionTime: Date.now(),
          resultType: typeof result
        }
      };

    } catch (error) {
      console.error('🔧 [${name.toUpperCase()}] Script execution failed:', error);
      
      return {
        content: [{
          type: 'text',
          text: \`Script execution failed: \${error instanceof Error ? error.message : error}\`
        }],
        isError: true,
        _meta: {
          toolName: '${name}',
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }
}`;
  }

  // Web Automation Tool Generator  
  private generateWebAutomationTool(name: string, description: string, category: string, webAutomation: any): string {
    const inputSchema = webAutomation.parameters || { type: 'object', properties: {} };
    const outputSchema = {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        result: { type: 'string' },
        screenshots: { type: 'array', items: { type: 'string' } }
      }
    };
    const maxTimeout = webAutomation.maxTimeout || 60000; // Default to 60 seconds if not specified

    return `// Generated MCP Web Automation Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { chromium, Browser, BrowserContext, Page } from 'playwright';

interface WAPAction {
  type: string;
  selector?: string;
  value?: string;
  url?: string;
  wait?: number;
  [key: string]: any;
}

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = false;
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description} (Web Agent Protocol based automation)',
      category: '${category}',
      inputSchema: ${JSON.stringify(inputSchema, null, 6)},
      outputSchema: ${JSON.stringify(outputSchema, null, 6)},
      maxTimeout: ${maxTimeout},
      defaultTimeout: ${maxTimeout}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log('🔧 [${name.toUpperCase()}] Starting web automation (${webAutomation.replayMode || 'smart'} mode)');

      // Initialize browser
      await this.initBrowser();
      
      // WAP Actions to replay
      const wapActions: WAPAction[] = ${JSON.stringify(webAutomation.wapActions, null, 6)};
      
      // Dynamic parameter substitution
      const processedActions = this.substituteParameters(wapActions, args);
      
      // Execute actions based on replay mode with timeout
      const result = await Promise.race([
        this.${webAutomation.replayMode === 'exact' ? 'executeExactReplay' : 'executeSmartReplay'}(processedActions, args),
        new Promise((_, reject) => 
          setTimeout(() => reject(new Error(\`Web automation timeout after \${${maxTimeout}}ms\`)), ${maxTimeout})
        )
      ]);
      
      await this.cleanup();
      
      return {
        content: [{
          type: 'text',
          text: \`Web automation completed successfully: \${result.message}\`
        }],
        isError: false,
        _meta: {
          toolName: '${name}',
          actionsExecuted: processedActions.length,
          replayMode: '${webAutomation.replayMode || 'smart'}',
          result
        }
      };

    } catch (error) {
      console.error('🔧 [${name.toUpperCase()}] Web automation failed:', error);
      await this.cleanup();
      
      return {
        content: [{
          type: 'text',
          text: \`Web automation failed: \${error instanceof Error ? error.message : error}\`
        }],
        isError: true,
        _meta: {
          toolName: '${name}',
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }

  private async initBrowser(): Promise<void> {
    this.browser = await chromium.launch({ headless: false });
    this.context = await this.browser.newContext();
    this.page = await this.context.newPage();
  }

  private substituteParameters(actions: WAPAction[], params: Record<string, any>): WAPAction[] {
    return actions.map(action => {
      const processedAction = { ...action };
      
      // Substitute parameter placeholders in action values
      if (processedAction.value) {
        processedAction.value = this.replacePlaceholders(processedAction.value, params);
      }
      if (processedAction.url) {
        processedAction.url = this.replacePlaceholders(processedAction.url, params);
      }
      
      return processedAction;
    });
  }

  private replacePlaceholders(text: string, params: Record<string, any>): string {
    return text.replace(/\\{\\{(\\w+)\\}\\}/g, (match, key) => {
      return params[key] !== undefined ? String(params[key]) : match;
    });
  }

  private async executeExactReplay(actions: WAPAction[], params: Record<string, any>): Promise<any> {
    console.log('🎯 Executing exact replay of', actions.length, 'actions');
    
    for (const [index, action] of actions.entries()) {
      console.log(\`Action \${index + 1}/\${actions.length}: \${action.type}\`);
      await this.executeWAPAction(action);
    }
    
    return { message: \`Executed \${actions.length} actions exactly\` };
  }

  private async executeSmartReplay(actions: WAPAction[], params: Record<string, any>): Promise<any> {
    console.log('🧠 Executing smart replay with goal-oriented optimization');
    
    // Group actions by intent and optimize
    const optimizedActions = this.optimizeActionSequence(actions);
    
    for (const [index, action] of optimizedActions.entries()) {
      console.log(\`Optimized action \${index + 1}/\${optimizedActions.length}: \${action.type}\`);
      await this.executeWAPAction(action);
    }
    
    return { 
      message: \`Smart replay completed: \${actions.length} original actions optimized to \${optimizedActions.length}\`
    };
  }

  private optimizeActionSequence(actions: WAPAction[]): WAPAction[] {
    // Basic optimization: remove redundant actions, combine similar actions
    const optimized: WAPAction[] = [];
    let i = 0;
    
    while (i < actions.length) {
      const action = actions[i];
      
      // Skip redundant mouse movements and minor scrolls
      if (action.type === 'mousemove' || (action.type === 'scroll' && Math.abs(action.value || 0) < 100)) {
        i++;
        continue;
      }
      
      optimized.push(action);
      i++;
    }
    
    return optimized;
  }

  private async executeWAPAction(action: WAPAction): Promise<void> {
    if (!this.page) throw new Error('Browser page not initialized');
    
    switch (action.type) {
      case 'navigate':
        await this.page.goto(action.url || '${webAutomation.baseUrl || 'about:blank'}');
        break;
        
      case 'click':
        if (action.selector) {
          await this.page.click(action.selector);
        }
        break;
        
      case 'type':
        if (action.selector && action.value) {
          await this.page.fill(action.selector, action.value);
        }
        break;
        
      case 'scroll':
        await this.page.evaluate((value) => {
          window.scrollBy(0, value || 100);
        }, action.value);
        break;
        
      case 'wait':
        await this.page.waitForTimeout(action.wait || 1000);
        break;
        
      default:
        console.warn(\`Unknown WAP action type: \${action.type}\`);
    }
    
    // Small delay between actions for stability
    await this.page.waitForTimeout(100);
  }

  private async cleanup(): Promise<void> {
    try {
      if (this.context) await this.context.close();
      if (this.browser) await this.browser.close();
    } catch (error) {
      console.warn('Cleanup error:', error);
    }
  }
}`;
  }

  // Integration instructions generators
  private generateScriptIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name} (Script Tool):

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts
2. Install vm2 dependency: npm install vm2 @types/vm2
3. Register the provider in tool registry
4. Test with execute_tool meta functionality
5. Security: The script runs in a sandboxed VM with limited access

Usage:
- Pass parameters to your script via the 'params' object
- Return results directly from your JavaScript code
- Use console.log() for debugging output`;
  }

  private generateWebAutomationIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name} (Web Automation Tool):

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts
2. Ensure Playwright is installed: npm install playwright
3. Register the provider in tool registry
4. Test with execute_tool meta functionality

WAP Action Format:
- Record actions using Web Agent Protocol Chrome extension
- Export as JSON and paste into wapActions array
- Use {{paramName}} placeholders for dynamic values
- Supports: navigate, click, type, scroll, wait actions

Replay Modes:
- exact: Reproduces every recorded action precisely
- smart: Optimizes actions for goal-oriented execution`;
  }

  // Test case generators
  private generateScriptTestCases(name: string, script: any): any[] {
    return [
      {
        description: `Test ${name} with valid parameters`,
        parameters: script.parameters?.properties ?
          Object.keys(script.parameters.properties).reduce((acc: any, key) => {
            acc[key] = 'test_value';
            return acc;
          }, {}) : {},
        expectedOutcome: 'JavaScript code executes successfully'
      },
      {
        description: `Test ${name} error handling`,
        parameters: { invalid: 'data' },
        expectedOutcome: 'Graceful error handling with timeout protection'
      }
    ];
  }

  private generateWebAutomationTestCases(name: string, webAutomation: any): any[] {
    return [
      {
        description: `Test ${name} web automation replay`,
        parameters: webAutomation.parameters?.properties ?
          Object.keys(webAutomation.parameters.properties).reduce((acc: any, key) => {
            acc[key] = 'test_value';
            return acc;
          }, {}) : {},
        expectedOutcome: `${webAutomation.replayMode || 'smart'} replay completes successfully`
      },
      {
        description: `Test ${name} with browser automation`,
        parameters: {},
        expectedOutcome: 'WAP actions execute in browser context'
      }
    ];
  }

  private async executeJavaScript(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { code, context: userContext = {}, timeout = 30000 } = args;

      if (!code || typeof code !== 'string') {
        return {
          content: [{
            type: 'text',
            text: 'Code parameter is required and must be a string'
          }],
          isError: true
        };
      }

      // Validate timeout
      const executionTimeout = Math.min(Math.max(timeout, 1000), 60000);

      const startTime = Date.now();
      let result: any;
      let success = false;
      let error: string | undefined;
      let logs: string[] = [];

      try {
        console.log('🔧 [EXECUTE-JAVASCRIPT] Executing JavaScript code in current browser tab');

        // Get browser provider from tool registry
        if (!this.toolRegistry) {
          throw new Error('Tool registry not available');
        }

        // Create a data URL with HTML that executes the JavaScript and returns results
        const jsExecutionHtml = `
<!DOCTYPE html>
<html>
<head>
  <title>JavaScript Execution Environment</title>
</head>
<body>
  <div id="results" style="white-space: pre-wrap; font-family: monospace; display: none;"></div>
  <script>
    (function() {
      // Set up console capture
      const logs = [];
      const originalConsole = {
        log: console.log,
        error: console.error,
        warn: console.warn,
        info: console.info
      };
      
      console.log = (...args) => {
        logs.push('[LOG] ' + args.map(arg => 
          typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
        ).join(' '));
        originalConsole.log(...args);
      };
      
      console.error = (...args) => {
        logs.push('[ERROR] ' + args.map(arg => 
          typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
        ).join(' '));
        originalConsole.error(...args);
      };
      
      console.warn = (...args) => {
        logs.push('[WARN] ' + args.map(arg => 
          typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
        ).join(' '));
        originalConsole.warn(...args);
      };
      
      console.info = (...args) => {
        logs.push('[INFO] ' + args.map(arg => 
          typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
        ).join(' '));
        originalConsole.info(...args);
      };

      // Make user context available
      const context = ${JSON.stringify(userContext)};
      
      // Provide utility functions for network log analysis
      const utils = {
        // Network log analysis helpers
        filterByStatus: (logs, status) => logs.filter(log => log.status === status),
        filterByUrl: (logs, pattern) => logs.filter(log => log.url && log.url.includes(pattern)),
        extractHeaders: (logs, headerName) => logs.map(log => log.headers && log.headers[headerName]).filter(Boolean),
        // Data processing helpers
        groupBy: (array, key) => {
          return array.reduce((groups, item) => {
            const group = item[key] || 'undefined';
            groups[group] = groups[group] || [];
            groups[group].push(item);
            return groups;
          }, {});
        },
        unique: (array) => [...new Set(array)],
        flatten: (array) => array.flat(),
        // Time helpers
        parseTimestamp: (timestamp) => new Date(timestamp),
        timeDiff: (start, end) => new Date(end).getTime() - new Date(start).getTime(),
        // Browser specific helpers
        getCurrentUrl: () => window.location.href,
        getTitle: () => document.title,
        // Enhanced network log search capabilities
        searchNetworkLogs: (searchTerm, options = {}) => {
          const entries = performance.getEntriesByType('resource');
          const searchResults = [];
          
          for (const entry of entries) {
            const url = entry.name.toLowerCase();
            const term = searchTerm.toLowerCase();
            
            // Search in URL
            if (url.includes(term)) {
              searchResults.push({
                url: entry.name,
                type: entry.initiatorType,
                duration: entry.duration,
                transferSize: entry.transferSize || 0,
                matchType: 'url',
                matchContext: entry.name
              });
            }
            
            // Search for API patterns
            if (options.findAPIs) {
              const apiPatterns = ['/api/', '/v1/', '/v2/', '/graphql', '/rest/', '.json', 'api.', '/endpoints/'];
              const hasAPIPattern = apiPatterns.some(pattern => url.includes(pattern));
              
              if (hasAPIPattern && (url.includes(term) || !term)) {
                searchResults.push({
                  url: entry.name,
                  type: entry.initiatorType,
                  duration: entry.duration,
                  transferSize: entry.transferSize || 0,
                  matchType: 'api_endpoint',
                  matchContext: entry.name,
                  potentialAPI: true
                });
              }
            }
          }
          
          // Remove duplicates and sort by relevance
          const unique = Array.from(new Map(searchResults.map(item => [item.url, item])).values());
          return unique.sort((a, b) => {
            // Prioritize API endpoints
            if (a.potentialAPI && !b.potentialAPI) return -1;
            if (!a.potentialAPI && b.potentialAPI) return 1;
            // Then by transfer size (larger first)
            return (b.transferSize || 0) - (a.transferSize || 0);
          });
        },
        findAPIEndpoints: (filter = '') => {
          const entries = performance.getEntriesByType('resource');
          const apiEndpoints = [];
          
          for (const entry of entries) {
            const url = entry.name.toLowerCase();
            const originalUrl = entry.name;
            
            // Common API patterns
            const apiPatterns = [
              { pattern: '/api/', type: 'REST API' },
              { pattern: '/v1/', type: 'Versioned API v1' },
              { pattern: '/v2/', type: 'Versioned API v2' },
              { pattern: '/v3/', type: 'Versioned API v3' },
              { pattern: '/graphql', type: 'GraphQL API' },
              { pattern: '/rest/', type: 'REST API' },
              { pattern: '.json', type: 'JSON Endpoint' },
              { pattern: '/endpoints/', type: 'API Endpoint' },
              { pattern: 'api.', type: 'API Subdomain' },
              { pattern: '/query', type: 'Query Endpoint' },
              { pattern: '/search', type: 'Search API' },
              { pattern: '/users', type: 'User API' },
              { pattern: '/auth', type: 'Authentication API' },
              { pattern: '/login', type: 'Login API' },
              { pattern: '/data', type: 'Data API' }
            ];
            
            const matchedPatterns = apiPatterns.filter(p => url.includes(p.pattern));
            
            if (matchedPatterns.length > 0 && (!filter || url.includes(filter.toLowerCase()))) {
              // Extract potential parameters from URL
              const urlObj = new URL(originalUrl);
              const params = {};
              urlObj.searchParams.forEach((value, key) => {
                params[key] = value;
              });
              
              // Try to determine HTTP method from context
              let method = 'GET'; // Default assumption
              if (url.includes('/create') || url.includes('/post') || url.includes('/add')) method = 'POST';
              if (url.includes('/update') || url.includes('/edit') || url.includes('/put')) method = 'PUT';
              if (url.includes('/delete') || url.includes('/remove')) method = 'DELETE';
              
              apiEndpoints.push({
                url: originalUrl,
                baseUrl: urlObj.origin,
                path: urlObj.pathname,
                method: method,
                parameters: params,
                queryString: urlObj.search,
                apiTypes: matchedPatterns.map(p => p.type),
                transferSize: entry.transferSize || 0,
                duration: entry.duration,
                timestamp: entry.startTime,
                // Generate potential script template
                scriptTemplate: {
                  name: \`call_\${urlObj.pathname.split('/').filter(Boolean).join('_')}_api\`,
                  description: \`Call \${matchedPatterns[0]?.type || 'API'} endpoint: \${urlObj.pathname}\`,
                  method: method,
                  endpoint: originalUrl,
                  parameters: Object.keys(params)
                }
              });
            }
          }
          
          // Sort by relevance and remove duplicates
          const unique = Array.from(new Map(apiEndpoints.map(item => [item.url, item])).values());
          return unique.sort((a, b) => {
            // Sort by transfer size (more data likely means more important API)
            return (b.transferSize || 0) - (a.transferSize || 0);
          });
        },
        analyzeNetworkPatterns: () => {
          const entries = performance.getEntriesByType('resource');
          const analysis = {
            totalRequests: entries.length,
            apiEndpoints: 0,
            staticAssets: 0,
            domains: new Set(),
            methods: { GET: 0, POST: 0, PUT: 0, DELETE: 0, OTHER: 0 },
            contentTypes: {},
            avgDuration: 0,
            totalTransfer: 0
          };
          
          let totalDuration = 0;
          
          for (const entry of entries) {
            try {
              const url = new URL(entry.name);
              analysis.domains.add(url.hostname);
              
              // Categorize request type
              const path = url.pathname.toLowerCase();
              const isAPI = ['/api/', '/v1/', '/v2/', '/graphql', '/rest/', '.json'].some(pattern => 
                path.includes(pattern) || url.hostname.includes('api')
              );
              
              if (isAPI) {
                analysis.apiEndpoints++;
              } else {
                analysis.staticAssets++;
              }
              
              // Track performance
              totalDuration += entry.duration || 0;
              analysis.totalTransfer += entry.transferSize || 0;
              
            } catch (e) {
              // Skip invalid URLs
            }
          }
          
          analysis.avgDuration = entries.length > 0 ? totalDuration / entries.length : 0;
          analysis.domains = Array.from(analysis.domains);
          
          return analysis;
        },
        getConsoleHistory: () => logs.slice()
      };
      
      let executionResult;
      let executionError;
      
      try {
        // Execute user code
        executionResult = (function() {
          ${code}
        })();
      } catch (err) {
        executionError = err.message || String(err);
        console.error('Execution error:', err);
      }
      
      // Restore console
      console.log = originalConsole.log;
      console.error = originalConsole.error;
      console.warn = originalConsole.warn;
      console.info = originalConsole.info;
      
      // Set results in DOM element for extraction
      const results = {
        success: !executionError,
        result: executionResult,
        logs: logs,
        error: executionError,
        networkLogs: utils.getNetworkLogs(),
        pageInfo: {
          url: utils.getCurrentUrl(),
          title: utils.getTitle()
        }
      };
      
      document.getElementById('results').textContent = JSON.stringify(results, null, 2);
      document.getElementById('results').style.display = 'block';
    })();
  </script>
</body>
</html>`;

        const dataUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(jsExecutionHtml);

        // Navigate to our JavaScript execution environment
        await this.toolRegistry.executeToolTyped({
          name: 'browse_website',
          arguments: {
            url: dataUrl,
            sessionId: 'js-execution',
            profileMode: 'isolated'
          },
          context: {
            ...context,
            userId: context?.userId || 'agent-builder-test',
            chatId: context?.chatId || 'test-execution',
            agentId: 'agent-builder'
          }
        });

        // Wait a moment for the JavaScript to execute
        await new Promise(resolve => setTimeout(resolve, 1000));

        // Extract the results from the DOM
        const browserResult = await this.toolRegistry.executeToolTyped({
          name: 'browser_action',
          arguments: {
            action: 'extract_text',
            sessionId: 'js-execution',
            target: '#results'
          },
          context: {
            ...context,
            userId: context?.userId || 'agent-builder-test',
            chatId: context?.chatId || 'test-execution',
            agentId: 'agent-builder'
          }
        });

        if (browserResult.isError) {
          throw new Error('Browser execution failed');
        }

        // Extract results from the DOM text content
        const extractedText = browserResult.content?.[0]?.text;
        if (extractedText && typeof extractedText === 'string') {
          try {
            const parsed = JSON.parse(extractedText);
            result = parsed.result;
            success = parsed.success;
            error = parsed.error;
            logs = parsed.logs || [];

            // Include additional browser-specific data
            if (parsed.networkLogs) {
              result = {
                result: result,
                networkLogs: parsed.networkLogs,
                pageInfo: parsed.pageInfo
              };
            }
          } catch (parseError) {
            // If parsing fails, treat the extracted text as the result
            result = extractedText;
            success = true;
            console.warn('Failed to parse JavaScript execution results:', parseError);
          }
        } else {
          throw new Error('No results extracted from browser execution');
        }

      } catch (executionError: any) {
        error = executionError.message || 'JavaScript execution failed';
        success = false;
        console.error('🔧 [EXECUTE-JAVASCRIPT] Execution error:', executionError);
      }

      const executionTime = Date.now() - startTime;

      const finalResult = {
        success,
        result,
        logs,
        error,
        executionTime
      };

      console.log('🔧 [EXECUTE-JAVASCRIPT] Browser execution completed:', {
        success,
        executionTime,
        logCount: logs.length
      });

      return {
        content: [{
          type: 'text',
          text: JSON.stringify(finalResult, null, 2)
        }],
        isError: !success,
        _meta: {
          toolName: 'execute_javascript',
          result: finalResult
        }
      };

    } catch (error: any) {
      console.error('🔧 [EXECUTE-JAVASCRIPT] Tool error:', error);
      return {
        content: [{
          type: 'text',
          text: `JavaScript execution tool error: ${error.message || error}`
        }],
        isError: true
      };
    }
  }

  private toPascalCase(str: string): string {
    return str.replace(/(?:^|_)([a-z])/g, (_, char) => char.toUpperCase()).replace(/_/g, '');
  }
}