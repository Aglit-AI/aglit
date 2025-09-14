import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { injectable, inject } from 'tsyringe';

import { OAuthManager } from '../../tools/auth/oauth-manager.js';
import { ToolRegistry } from '../../tools/tool-registry.js';

// Interface for custom tools created via create_tool MCP
export interface CustomTool {
  id: string;
  name: string;
  description: string;
  type: 'script' | 'web_automation';
  category: string;
  toolCode: string;
  integrationInstructions: string;
  testCases: any[];
  metadata: {
    createdAt: string;
    updatedAt: string;
    maxTimeout?: number;
    language?: string;
    replayMode?: string;
    [key: string]: any;
  };
  // Input/output schemas for the tool
  inputSchema?: any;
  outputSchema?: any;
}

// Storage structure for custom tools
interface CustomToolsStorage {
  [userId: string]: {
    [toolId: string]: CustomTool;
  };
}

@injectable()
export class UserToolsService {
  private customToolsFilePath: string;

  constructor(
    @inject('OAuthManager') private oauthManager: OAuthManager,
    @inject('ToolRegistry') private toolRegistry: ToolRegistry
  ) {
    // Initialize custom tools storage path
    const appDataDir = path.join(os.homedir(), '.enterprise-desktop');
    this.customToolsFilePath = path.join(appDataDir, 'custom-tools.json');
    
    // Ensure directory exists
    if (!fs.existsSync(appDataDir)) {
      fs.mkdirSync(appDataDir, { recursive: true });
    }
    
    // Initialize storage file if it doesn't exist
    if (!fs.existsSync(this.customToolsFilePath)) {
      this.saveCustomToolsStorage({});
    }
  }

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

  // Custom tool management methods

  private loadCustomToolsStorage(): CustomToolsStorage {
    try {
      const data = fs.readFileSync(this.customToolsFilePath, 'utf8');
      return JSON.parse(data);
    } catch (error) {
      console.error('Failed to load custom tools storage:', error);
      return {};
    }
  }

  private saveCustomToolsStorage(storage: CustomToolsStorage): void {
    try {
      fs.writeFileSync(this.customToolsFilePath, JSON.stringify(storage, null, 2), 'utf8');
    } catch (error) {
      console.error('Failed to save custom tools storage:', error);
      throw new Error('Failed to save custom tools');
    }
  }

  async saveCustomTool(userId: string, createToolResult: any): Promise<CustomTool> {
    const storage = this.loadCustomToolsStorage();
    
    if (!storage[userId]) {
      storage[userId] = {};
    }

    // Generate unique tool ID
    const toolId = `custom_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    // Extract metadata from create_tool result
    const metadata = createToolResult.metadata || {};
    
    const customTool: CustomTool = {
      id: toolId,
      name: metadata.name || 'Unnamed Tool',
      description: metadata.description || 'Custom tool created via MCP',
      type: metadata.type || 'script',
      category: metadata.category || 'custom',
      toolCode: createToolResult.toolCode || '',
      integrationInstructions: createToolResult.integrationInstructions || '',
      testCases: createToolResult.testCases || [],
      metadata: {
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        maxTimeout: metadata.maxTimeout,
        language: metadata.language,
        replayMode: metadata.replayMode,
        ...metadata
      },
      inputSchema: metadata.inputSchema,
      outputSchema: metadata.outputSchema
    };

    storage[userId][toolId] = customTool;
    this.saveCustomToolsStorage(storage);

    console.log(`💾 [USER-TOOLS] Saved custom tool: ${customTool.name} (${toolId})`);
    return customTool;
  }

  async getCustomTools(userId: string): Promise<CustomTool[]> {
    const storage = this.loadCustomToolsStorage();
    const userTools = storage[userId] || {};
    return Object.values(userTools).sort((a, b) => 
      new Date(b.metadata.createdAt).getTime() - new Date(a.metadata.createdAt).getTime()
    );
  }

  async getCustomTool(userId: string, toolId: string): Promise<CustomTool | null> {
    const storage = this.loadCustomToolsStorage();
    return storage[userId]?.[toolId] || null;
  }

  async deleteCustomTool(userId: string, toolId: string): Promise<boolean> {
    const storage = this.loadCustomToolsStorage();
    
    if (!storage[userId]?.[toolId]) {
      return false;
    }

    const toolName = storage[userId][toolId].name;
    delete storage[userId][toolId];
    
    // Clean up empty user entries
    if (Object.keys(storage[userId]).length === 0) {
      delete storage[userId];
    }

    this.saveCustomToolsStorage(storage);
    console.log(`🗑️ [USER-TOOLS] Deleted custom tool: ${toolName} (${toolId})`);
    return true;
  }

  async testCustomTool(userId: string, toolId: string, testParams: any = {}): Promise<any> {
    const tool = await this.getCustomTool(userId, toolId);
    if (!tool) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    // TODO: Implement actual tool execution based on type
    // For now, return a mock success response
    console.log(`🧪 [USER-TOOLS] Testing custom tool: ${tool.name} (${toolId})`);
    
    return {
      success: true,
      result: `Test execution of ${tool.name} completed successfully`,
      testParams,
      executedAt: new Date().toISOString(),
      toolType: tool.type,
      executionTime: Math.floor(Math.random() * 1000) + 100 // Mock execution time
    };
  }
}
