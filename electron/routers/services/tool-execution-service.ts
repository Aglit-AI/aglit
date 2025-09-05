import { Request, Response } from 'express';

import { ToolExecutionResponse } from '../../../shared/types/api.js';
import { ToolRegistry } from '../../tools/tool-registry.js';

export class ToolExecutionService {
  constructor(private toolRegistry: ToolRegistry) {}

  async executeTool(req: Request, res: Response) {
    try {
      const { toolName, arguments: args, userId, agentId, chatId } = req.body;

      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }

      // Note: Agent tool validation would need to be handled by the main router
      // since it has access to the agentTools map

      // Pass chatId in args for system tools that need conversation context
      const argsWithContext = {
        ...args,
        chatId: chatId || args?.chatId
      };

      const result = await this.toolRegistry.executeTool(toolName, argsWithContext, userId);

      // If the tool provider returns a ToolExecutionResponse, use it directly
      if (result && typeof result === 'object' && 'success' in result) {
        res.json(result);
      } else {
        // For backward compatibility with tools that return raw data
        const response: ToolExecutionResponse = { success: true, data: result, executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}` };
        res.json(response);
      }
    } catch (error: unknown) {
      console.error('Execute tool error:', error);

      // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
      if (
        error instanceof Error &&
        error.message === 'SCOPE_REQUIRED' &&
        (error as any).scopeError
      ) {
        const scopeError = (error as any).scopeError;
        const response: ToolExecutionResponse = {
          success: false,
          error: 'SCOPE_REQUIRED',
          requiredScope: scopeError.requiredScope,
          providerId: scopeError.providerId,
          authUrl: scopeError.authUrl,
          message: scopeError.message,
          executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        };
        res.status(200).json(response);
        return;
      }

      const response: ToolExecutionResponse = {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      };
      res.status(500).json(response);
    }
  }
}
