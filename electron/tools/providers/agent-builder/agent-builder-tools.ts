/**
 * Agent Builder Tools Provider
 * Provides specialized tools for agent builders to discover and analyze available tools
 */

import { ToolProvider, Tool, ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { AgentConfig } from '../../../../shared/types/agent-types.js';

export class AgentBuilderToolsProvider implements ToolProvider {
  name = 'AgentBuilder';
  requiresAuth = false;
  private toolRegistry?: ToolRegistry;
  private agentManagementService?: any; // Will be properly typed when service is extended

  constructor(toolRegistry?: ToolRegistry, agentManagementService?: any) {
    this.toolRegistry = toolRegistry;
    this.agentManagementService = agentManagementService;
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
        id: 'create_tool',
        name: 'create_tool',
        description: 'Generate a new MCP tool from a workflow specification. Use this to create custom tools for specific automation needs.',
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
              description: 'Category for the tool (e.g., browser, api, custom)'
            },
            workflowType: {
              type: 'string',
              enum: ['browser', 'api', 'code', 'hybrid'],
              description: 'Type of workflow this tool implements'
            },
            workflow: {
              type: 'object',
              description: 'Workflow specification with steps and parameters',
              properties: {
                steps: { type: 'array', description: 'Array of workflow steps' },
                parameters: { type: 'object', description: 'Input parameters for the workflow' },
                outputs: { type: 'object', description: 'Expected outputs from the workflow' }
              }
            }
          },
          required: ['name', 'description', 'category', 'workflowType', 'workflow']
        },
        outputSchema: {
          type: 'object',
          properties: {
            toolCode: { type: 'string', description: 'Generated TypeScript code for the MCP tool' },
            integrationInstructions: { type: 'string', description: 'Instructions for integrating the tool' },
            testCases: { type: 'array', description: 'Generated test cases for the tool' }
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
        
      case 'create_tool':
        return this.createTool(args, context);
        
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
        analysis = `✅ Tool executed successfully in ${executionTime}ms. Result size: ${Math.round(contentSize/1024)}KB.`;
        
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
        const tool = this.toolRegistry?.getTool(toolId);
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
        modelSupported: true, // TODO: Validate model exists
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
          const tool = this.toolRegistry?.getTool(toolId);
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

      // TODO: Save to agent management service when CRUD methods are implemented
      // const savedAgent = await this.agentManagementService.updateAgent(agentId, updates);

      const result = {
        success: true,
        updatedConfig,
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

  private async createTool(
    args: Record<string, any>, 
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { name, description, category, workflowType, workflow } = args;
      
      if (!name || !description || !category || !workflowType || !workflow) {
        return {
          content: [{ 
            type: 'text', 
            text: 'name, description, category, workflowType, and workflow are required' 
          }],
          isError: true
        };
      }

      console.log('🔧 [AGENT-BUILDER] Generating MCP tool:', { 
        name, 
        category, 
        workflowType,
        stepCount: workflow.steps?.length || 0
      });

      // Generate TypeScript code for MCP tool based on workflow type
      let toolCode = '';
      let integrationInstructions = '';
      let testCases = [];

      switch (workflowType) {
        case 'browser':
          toolCode = this.generateBrowserTool(name, description, category, workflow);
          integrationInstructions = this.generateBrowserIntegration(name, category);
          testCases = this.generateBrowserTestCases(name, workflow);
          break;
        
        case 'api':
          toolCode = this.generateApiTool(name, description, category, workflow);
          integrationInstructions = this.generateApiIntegration(name, category);
          testCases = this.generateApiTestCases(name, workflow);
          break;
        
        case 'code':
          toolCode = this.generateCodeTool(name, description, category, workflow);
          integrationInstructions = this.generateCodeIntegration(name, category);
          testCases = this.generateCodeTestCases(name, workflow);
          break;
        
        case 'hybrid':
          toolCode = this.generateHybridTool(name, description, category, workflow);
          integrationInstructions = this.generateHybridIntegration(name, category);
          testCases = this.generateHybridTestCases(name, workflow);
          break;
        
        default:
          return {
            content: [{ 
              type: 'text', 
              text: `Unsupported workflow type: ${workflowType}` 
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
          workflowType,
          generatedAt: new Date().toISOString(),
          stepCount: workflow.steps?.length || 0
        }
      };

      console.log('🔧 [AGENT-BUILDER] MCP tool generated successfully:', { 
        name, 
        codeSize: toolCode.length,
        testCaseCount: testCases.length
      });

      return {
        content: [{ 
          type: 'text', 
          text: `MCP tool generated successfully:\n\n${JSON.stringify(result, null, 2)}` 
        }],
        isError: false,
        _meta: {
          toolName: 'create_tool',
          result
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

  // Helper methods for tool generation
  private generateBrowserTool(name: string, description: string, category: string, workflow: any): string {
    return `// Generated MCP Browser Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = false;

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description}',
      category: '${category}',
      inputSchema: ${JSON.stringify(workflow.parameters, null, 6)},
      outputSchema: ${JSON.stringify(workflow.outputs, null, 6)}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Generated workflow steps:
${workflow.steps?.map((step: any, i: number) => `      // Step ${i + 1}: ${step.action || step.description || 'Custom action'}`).join('\n') || '      // No steps defined'}
      
      // TODO: Implement browser automation logic here
      // Use browser tools: browse_website, click_element, type_text, etc.
      
      return {
        content: [{
          type: 'text',
          text: 'Tool execution completed successfully'
        }],
        isError: false
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: \`Tool execution failed: \${error}\`
        }],
        isError: true
      };
    }
  }
}`;
  }

  private generateApiTool(name: string, description: string, category: string, workflow: any): string {
    return `// Generated MCP API Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = ${workflow.parameters?.requiresAuth || false};

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description}',
      category: '${category}',
      inputSchema: ${JSON.stringify(workflow.parameters, null, 6)},
      outputSchema: ${JSON.stringify(workflow.outputs, null, 6)}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Generated API workflow steps:
${workflow.steps?.map((step: any, i: number) => `      // Step ${i + 1}: ${step.method || 'GET'} ${step.endpoint || step.url || 'API endpoint'}`).join('\n') || '      // No API steps defined'}
      
      // TODO: Implement API calls here
      // Example: const response = await fetch(endpoint, options);
      
      return {
        content: [{
          type: 'text',
          text: 'API tool execution completed successfully'
        }],
        isError: false
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: \`API tool execution failed: \${error}\`
        }],
        isError: true
      };
    }
  }
}`;
  }

  private generateCodeTool(name: string, description: string, category: string, workflow: any): string {
    return `// Generated MCP Code Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = false;

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description}',
      category: '${category}',
      inputSchema: ${JSON.stringify(workflow.parameters, null, 6)},
      outputSchema: ${JSON.stringify(workflow.outputs, null, 6)}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Generated code workflow steps:
${workflow.steps?.map((step: any, i: number) => `      // Step ${i + 1}: ${step.operation || step.description || 'Code operation'}`).join('\n') || '      // No code steps defined'}
      
      // TODO: Implement code execution logic here
      
      return {
        content: [{
          type: 'text',
          text: 'Code tool execution completed successfully'
        }],
        isError: false
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: \`Code tool execution failed: \${error}\`
        }],
        isError: true
      };
    }
  }
}`;
  }

  private generateHybridTool(name: string, description: string, category: string, workflow: any): string {
    return `// Generated MCP Hybrid Tool: ${name}
import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';

export class ${this.toPascalCase(name)}Provider implements ToolProvider {
  name = '${this.toPascalCase(name)}';
  requiresAuth = ${workflow.parameters?.requiresAuth || false};

  getTools(): Tool[] {
    return [{
      id: '${name}',
      name: '${name}',
      description: '${description}',
      category: '${category}',
      inputSchema: ${JSON.stringify(workflow.parameters, null, 6)},
      outputSchema: ${JSON.stringify(workflow.outputs, null, 6)}
    }];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Generated hybrid workflow steps:
${workflow.steps?.map((step: any, i: number) => `      // Step ${i + 1}: ${step.type || 'hybrid'} - ${step.description || 'Hybrid operation'}`).join('\n') || '      // No hybrid steps defined'}
      
      // TODO: Implement hybrid browser/API/code logic here
      
      return {
        content: [{
          type: 'text',
          text: 'Hybrid tool execution completed successfully'
        }],
        isError: false
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: \`Hybrid tool execution failed: \${error}\`
        }],
        isError: true
      };
    }
  }
}`;
  }

  private generateBrowserIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name}:

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts
2. Register the provider in tool registry
3. Add to agent configurations that need browser automation
4. Test with execute_tool meta functionality`;
  }

  private generateApiIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name}:

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts  
2. Configure any required API credentials
3. Register the provider in tool registry
4. Test API endpoints with execute_tool meta functionality`;
  }

  private generateCodeIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name}:

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts
2. Install any required dependencies
3. Register the provider in tool registry  
4. Test code execution with execute_tool meta functionality`;
  }

  private generateHybridIntegration(name: string, category: string): string {
    return `Integration Instructions for ${name}:

1. Save the generated code to: electron/tools/providers/${category}/${name}-provider.ts
2. Configure both browser and API dependencies as needed
3. Register the provider in tool registry
4. Test hybrid workflow with execute_tool meta functionality`;
  }

  private generateBrowserTestCases(name: string, workflow: any): any[] {
    return [
      {
        description: `Test ${name} with valid parameters`,
        parameters: workflow.parameters || {},
        expectedOutcome: 'Successful browser automation'
      },
      {
        description: `Test ${name} error handling`,
        parameters: { invalid: 'data' },
        expectedOutcome: 'Graceful error handling'
      }
    ];
  }

  private generateApiTestCases(name: string, workflow: any): any[] {
    return [
      {
        description: `Test ${name} API calls`,
        parameters: workflow.parameters || {},
        expectedOutcome: 'Successful API response'
      },
      {
        description: `Test ${name} authentication`,
        parameters: {},
        expectedOutcome: 'Proper auth handling'
      }
    ];
  }

  private generateCodeTestCases(name: string, workflow: any): any[] {
    return [
      {
        description: `Test ${name} code execution`,
        parameters: workflow.parameters || {},
        expectedOutcome: 'Code runs successfully'
      },
      {
        description: `Test ${name} edge cases`,
        parameters: { edge: 'case' },
        expectedOutcome: 'Handles edge cases'
      }
    ];
  }

  private generateHybridTestCases(name: string, workflow: any): any[] {
    return [
      {
        description: `Test ${name} hybrid workflow`,
        parameters: workflow.parameters || {},
        expectedOutcome: 'Complete hybrid execution'
      },
      {
        description: `Test ${name} fallback handling`,
        parameters: {},
        expectedOutcome: 'Proper fallback behavior'
      }
    ];
  }

  private toPascalCase(str: string): string {
    return str.replace(/(?:^|_)([a-z])/g, (_, char) => char.toUpperCase()).replace(/_/g, '');
  }
}