import { Request, Response } from 'express';
import { OAuthManager } from '../../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../../tools/tool-registry.js';

export class UserToolsService {
  constructor(
    private oauthManager: OAuthManager,
    private toolRegistry: ToolRegistry
  ) {}

  async getUserTools(req: Request, res: Response) {
    try {
      const { userId } = req.query;
      
      if (!userId) {
        res.status(400).json({ error: 'userId query parameter is required' });
        return;
      }

      const allTools = this.toolRegistry.getAllTools();
      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];
      
      for (const tool of allTools) {
        if (tool.requiresAuth) {
          const connection = this.oauthManager.getConnection(userId as string, tool.providerId || '');
          if (connection) {
            availableTools.push(tool);
          } else {
            unavailableTools.push({ ...tool, reason: 'Authentication required' });
          }
        } else {
          availableTools.push(tool);
        }
      }
      
      res.json({ 
        availableTools, 
        unavailableTools,
        total: allTools.length,
        available: availableTools.length,
        unavailable: unavailableTools.length
      });
    } catch (error) {
      console.error('Get user tools error:', error);
      res.status(500).json({ error: 'Failed to get user tools' });
    }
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