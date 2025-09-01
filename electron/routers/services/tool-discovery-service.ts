import { Request, Response } from 'express';
import { ToolRegistry } from '../../tools/tool-registry.js';

export class ToolDiscoveryService {
  constructor(private toolRegistry: ToolRegistry) {}

  async listTools(req: Request, res: Response) {
    try {
      const { agentId, category, provider } = req.query;
      let tools = this.toolRegistry.getAllTools();
      
      // Apply filters
      if (agentId) {
        // Note: This would need access to agentTools map from the main router
        // For now, we'll pass this filtering responsibility to the caller
        tools = tools.filter(tool => {
          // This filtering logic will be handled by the main router
          return true;
        });
      }
      
      if (category) {
        tools = tools.filter(tool => tool.category === category);
      }
      
      if (provider) {
        tools = tools.filter(tool => tool.providerId === provider);
      }
      
      res.json({ tools });
    } catch (error) {
      console.error('List tools error:', error);
      res.status(500).json({ error: 'Failed to list tools' });
    }
  }

  async getToolCategories(req: Request, res: Response) {
    try {
      const categories = new Map<string, number>();
      
      for (const tool of this.toolRegistry.getAllTools()) {
        categories.set(tool.category, (categories.get(tool.category) || 0) + 1);
      }
      
      const result = Array.from(categories.entries()).map(([category, count]) => ({
        category,
        count
      }));
      
      res.json({ categories: result });
    } catch (error) {
      console.error('Get tool categories error:', error);
      res.status(500).json({ error: 'Failed to get tool categories' });
    }
  }

  async getProviders(req: Request, res: Response) {
    try {
      const providers = this.toolRegistry.getProviders().map(p => ({
        id: p.name,
        name: p.name,
        requiresAuth: p.requiresAuth
      }));
      
      res.json({ providers });
    } catch (error) {
      console.error('List providers error:', error);
      res.status(500).json({ error: 'Failed to list providers' });
    }
  }
}