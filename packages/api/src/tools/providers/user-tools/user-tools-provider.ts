/**
 * User Tools Provider
 * Provides tools for managing user-created custom tools
 */

import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry';
import { CallToolResult } from '@aglit-ai/types';
import { UserToolsService } from '../../../services/tool/user-tools-service';
import { injectable, inject } from 'tsyringe';

@injectable()
export class UserToolsProvider implements ToolProvider {
  name = 'user-tools';
  requiresAuth = false;

  constructor(
    @inject('UserToolsService') private userToolsService: UserToolsService
  ) {}

  getTools(): Tool[] {
    return [
      {
        id: 'list_user_tools',
        name: 'list_user_tools',
        description: 'List all available user tools including built-in and custom tools',
        shortDescription: 'List all available user tools',
        categories: ['Tools', 'Management', 'User'],
        providerId: 'user-tools',
        inputSchema: {
          type: 'object',
          properties: {},
          required: []
        },
        outputSchema: {
          type: 'object',
          properties: {
            tools: {
              type: 'array',
              description: 'Available tools',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  description: { type: 'string' },
                  shortDescription: { type: 'string' },
                  categories: { type: 'array', items: { type: 'string' } },
                  providerId: { type: 'string' },
                  requiresAuth: { type: 'boolean' }
                }
              }
            },
            unavailableTools: {
              type: 'array',
              description: 'Tools that require authentication or are unavailable'
            },
            total: { type: 'number', description: 'Total number of tools' },
            available: { type: 'number', description: 'Number of available tools' },
            customTools: {
              type: 'array',
              description: 'User-created custom tools'
            }
          }
        }
      },
      {
        id: 'get_user_tool',
        name: 'get_user_tool',
        description: 'Get detailed information about a specific user tool by ID',
        shortDescription: 'Get detailed tool information',
        categories: ['Tools', 'Management', 'User'],
        providerId: 'user-tools',
        inputSchema: {
          type: 'object',
          properties: {
            toolId: {
              type: 'string',
              description: 'The ID of the tool to retrieve'
            }
          },
          required: ['toolId']
        },
        outputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            tool: { type: 'object', description: 'Complete tool definition' },
            createdAt: { type: 'string' },
            updatedAt: { type: 'string' },
            testCases: { type: 'array', description: 'Test cases for the tool' }
          }
        }
      },
      {
        id: 'update_user_tool',
        name: 'update_user_tool',
        description: 'Update an existing user tool with new configuration',
        shortDescription: 'Update a user tool',
        categories: ['Tools', 'Management', 'User'],
        providerId: 'user-tools',
        inputSchema: {
          type: 'object',
          properties: {
            toolId: {
              type: 'string',
              description: 'The ID of the tool to update'
            },
            tool: {
              type: 'object',
              description: 'Updated tool definition',
              properties: {
                name: { type: 'string' },
                description: { type: 'string' },
                category: { type: 'string' },
                inputSchema: { type: 'object' },
                outputSchema: { type: 'object' },
                type: { type: 'string', enum: ['code', 'browser'] },
                body: { type: 'object' }
              }
            },
            testCases: {
              type: 'array',
              description: 'Test cases for the tool',
              items: { type: 'object' }
            }
          },
          required: ['toolId', 'tool']
        },
        outputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            tool: { type: 'object', description: 'Updated tool definition' },
            createdAt: { type: 'string' },
            updatedAt: { type: 'string' },
            testCases: { type: 'array' }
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
      case 'list_user_tools':
        return this.listUserTools(args, context);

      case 'get_user_tool':
        return this.getUserTool(args, context);

      case 'update_user_tool':
        return this.updateUserTool(args, context);

      default:
        throw new Error(`Unknown user tools tool: ${toolName}`);
    }
  }

  private async listUserTools(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Use default user ID for now - in the future this could come from context
      const userId = 'default-user';
      const result = await this.userToolsService.getUserTools(userId);
      const customTools = await this.userToolsService.getCustomTools(userId);

      return {
        content: [{
          type: 'text',
          text: `Found ${result.total} tools total:\n` +
                `- ${result.available} available tools\n` +
                `- ${result.unavailable} unavailable tools (require authentication)\n` +
                `- ${customTools?.length || 0} custom user tools\n\n` +
                `Available tools: ${result.tools.map((t: any) => `${t.name} (${t.id})`).join(', ')}\n\n` +
                `Custom tools: ${customTools?.map((t: any) => `${t.tool.name} (${t.id})`).join(', ') || 'None'}`
        }],
        isError: false,
        _meta: {
          toolResult: {
            ...result,
            customTools
          }
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to list user tools: ${error}`
        }],
        isError: true
      };
    }
  }

  private async getUserTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { toolId } = args;
      if (!toolId) {
        throw new Error('toolId is required');
      }

      // Use default user ID for now
      const userId = 'default-user';
      const tool = await this.userToolsService.getCustomTool(userId, toolId);

      if (!tool) {
        return {
          content: [{
            type: 'text',
            text: `Tool with ID '${toolId}' not found`
          }],
          isError: true
        };
      }

      return {
        content: [{
          type: 'text',
          text: `Tool: ${tool.tool.name}\n` +
                `ID: ${tool.id}\n` +
                `Description: ${tool.tool.description}\n` +
                `Type: ${tool.tool.type}\n` +
                `Category: ${tool.tool.category}\n` +
                `Created: ${tool.createdAt}\n` +
                `Updated: ${tool.updatedAt}\n` +
                `Test Cases: ${tool.testCases.length} defined\n\n` +
                `Input Schema: ${JSON.stringify(tool.tool.inputSchema, null, 2)}\n\n` +
                `Body: ${JSON.stringify(tool.tool.body, null, 2)}`
        }],
        isError: false,
        _meta: {
          tool
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to get user tool: ${error}`
        }],
        isError: true
      };
    }
  }

  private async updateUserTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { toolId, tool, testCases } = args;
      if (!toolId || !tool) {
        throw new Error('toolId and tool are required');
      }

      // Use default user ID for now
      const userId = 'default-user';
      const payload = { tool, testCases: testCases || [] };
      const updatedTool = await this.userToolsService.updateCustomTool(userId, toolId, payload);

      return {
        content: [{
          type: 'text',
          text: `Successfully updated tool: ${updatedTool.tool.name}\n` +
                `ID: ${updatedTool.id}\n` +
                `Type: ${updatedTool.tool.type}\n` +
                `Updated: ${updatedTool.updatedAt}\n\n` +
                `The tool has been saved and is now available for use by agents.`
        }],
        isError: false,
        _meta: {
          updatedTool
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to update user tool: ${error}`
        }],
        isError: true
      };
    }
  }
}