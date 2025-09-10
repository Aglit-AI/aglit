import { Request, Response } from 'express';

import { OAuthManager } from '../../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../../tools/tool-registry.js';

export class UserToolsService {
  constructor(
    private oauthManager: OAuthManager,
    private toolRegistry: ToolRegistry
  ) {}

  async getUserTools(userId: string) {
    const allTools = this.toolRegistry.getAllTools();
    const availableTools: any[] = [];
    const unavailableTools: Array<any & { reason: string }> = [];

    for (const tool of allTools) {
      // Create a serializable version of the tool (remove functions and non-serializable objects)
      const serializableTool = {
        id: tool.id,
        name: tool.name,
        description: tool.description,
        category: tool.category,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        providerId: tool.providerId,
        requiresAuth: tool.requiresAuth,
        // Explicitly exclude functions and other non-serializable properties
      };

      if (tool.requiresAuth) {
        const connection = this.oauthManager.getConnection(userId, tool.providerId || '');
        if (connection) {
          availableTools.push(serializableTool);
        } else {
          unavailableTools.push({ ...serializableTool, reason: 'Authentication required' });
        }
      } else {
        availableTools.push(serializableTool);
      }
    }

    return {
      tools: availableTools, // Changed to match expected format
      unavailableTools,
      total: allTools.length,
      available: availableTools.length,
      unavailable: unavailableTools.length,
    };
  }

  async getAvailableTools(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];

      const allTools = this.toolRegistry.getAllTools();

      for (const tool of allTools) {
        if (tool.requiresAuth) {
          const connection = this.oauthManager.getConnection(userId, tool.providerId || '');
          if (connection) {
            availableTools.push(tool);
          } else {
            unavailableTools.push({ ...tool, reason: 'Authentication required' });
          }
        } else {
          availableTools.push(tool);
        }
      }

      res.json({ availableTools, unavailableTools });
    } catch (error) {
      console.error('List available tools error:', error);
      res.status(500).json({ error: 'Failed to list available tools' });
    }
  }
}
