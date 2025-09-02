import { Request, Response } from 'express';

import { ToolExecutionResponse } from '../../../shared/types/api.js';
import { getDefaultAgents } from '../../config/default-agents.js';
import { ToolRegistry } from '../../tools/tool-registry.js';

// Default contexts for each tool
const DEFAULT_TOOL_CONTEXTS: Record<string, string> = {
  // Google Workspace tools
  google_calendar_list: 'Schedule meetings and manage calendar events',
  google_drive_list: 'Organize and locate important documents',
  google_gmail_list: 'Help with professional email management and reading',
  google_gmail_send: 'Send professional emails and manage communication',
  google_find_contact: 'Find and manage contacts in Google Workspace',
  // Microsoft 365 tools
  microsoft_calendar_list: 'Schedule meetings and manage calendar events in Microsoft 365',
  microsoft_drive_list: 'Organize and locate important documents in OneDrive/SharePoint',
  microsoft_mail_list: 'Help with professional email management and reading in Outlook',
};

// Helper function to get tool context with fallback to default
const getToolContext = (toolName: string, agentContexts?: Record<string, string>): string => {
  return agentContexts?.[toolName] || DEFAULT_TOOL_CONTEXTS[toolName] || `Use the ${toolName} tool`;
};

export class AgentManagementService {
  constructor(private toolRegistry: ToolRegistry) {}

  // Get agent data (HTTP handler)
  async getAgent(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      const defaultAgents = getDefaultAgents();
      const defaultAgent = defaultAgents.find(agent => agent.id === agentId);

      if (!defaultAgent) {
        return res.status(404).json({ error: 'Agent not found' });
      }

      res.json(defaultAgent);
    } catch (error) {
      console.error('Get agent error:', error);
      res.status(500).json({ error: 'Failed to get agent' });
    }
  }

  async executeAgentTool(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      const { toolName, arguments: args, userId } = req.body;

      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }

      // Look up agent tools from the agent management service with DEFAULT_AGENTS fallback
      const agentConfig = this.getAgent(agentId);
      if (!agentConfig) {
        res.status(404).json({ error: 'Agent not found' });
        return;
      }

      const agenttoolIds = agentConfig.toolIds;
      if (!agenttoolIds.includes(toolName)) {
        res.status(403).json({
          error: `Agent ${agentId} does not have access to tool: ${toolName}`,
          availableTools: agenttoolIds,
        });
        return;
      }

      // Execute the tool
      const result = await this.toolRegistry.executeTool(toolName, args, userId);
      console.log('result', result);
      const response: ToolExecutionResponse = { success: true, data: result };
      res.json(response);
    } catch (error: any) {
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
        };
        res.status(200).json(response);
        return;
      }

      const response: ToolExecutionResponse = {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to execute tool',
      };
      res.status(500).json(response);
    }
  }

  async listAgents(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      // For now, return mock agents - this would be replaced with actual agent storage
      const agents = [
        { id: 'default', name: 'Default Agent', userId, tools: [] },
        {
          id: 'assistant',
          name: 'Assistant Agent',
          userId,
          tools: ['google_calendar_list', 'google_drive_list'],
        },
      ];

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
      const agentConfig = this.getAgent(agentId);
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
