import { Request, Response } from 'express';
import { ToolRegistry } from '../../tools/tool-registry.js';

export class ToolExecutionService {
  constructor(private toolRegistry: ToolRegistry) {}

  async executeTool(req: Request, res: Response) {
    try {
      const { toolName, arguments: args, userId, agentId } = req.body;
      
      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }
      
      // Note: Agent tool validation would need to be handled by the main router
      // since it has access to the agentTools map
      
      const result = await this.toolRegistry.executeTool(toolName, args || {}, userId);
      res.json({ success: true, result });
    } catch (error: any) {
      console.error('Execute tool error:', error);
      
      // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        res.status(200).json({ 
          success: false, 
          error: 'SCOPE_REQUIRED',
          requiredScope: error.scopeError.requiredScope,
          providerId: error.scopeError.providerId,
          authUrl: error.scopeError.authUrl,
          message: error.scopeError.message
        });
        return;
      }
      
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }
}