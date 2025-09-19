import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { injectable, inject } from 'tsyringe';

import { OAuthManager } from '../tools/auth/oauth-manager';
import { ToolRegistry } from '../tools/tool-registry';
import { StorageManager } from './storage-manager';

// Interface for custom tools created via create_tool MCP
type CustomToolType = 'code' | 'browser';

export interface CustomTool {
  id: string;
  name: string;
  description: string;
  type: CustomToolType;
  category: string;
  toolCode: string;
  codeFilePath?: string;
  integrationInstructions: string;
  testCases: any[];
  metadata: {
    createdAt: string;
    updatedAt: string;
    maxTimeout?: number;
    language?: string;
    replayMode?: string;
    security?: string;
    setup?: string;
    browserStartUrl?: string;
    browserWorkflow?: string;
    [key: string]: any;
  };
  // Input/output schemas for the tool
  inputSchema?: any;
  outputSchema?: any;
}

interface StoredCustomTool extends Omit<CustomTool, 'toolCode'> {
  toolCode?: string;
}

interface NormalizedCustomToolPayload {
  metadata: Record<string, any>;
  toolCode: string;
  integrationInstructions: string;
  testCases: any[];
  inputSchema?: any;
  outputSchema?: any;
  hasToolCode: boolean;
  hasIntegration: boolean;
  hasTestCases: boolean;
  hasInputSchema: boolean;
  hasOutputSchema: boolean;
}

// Storage structure for custom tools
interface CustomToolsStorage {
  [userId: string]: {
    [toolId: string]: StoredCustomTool;
  };
}

@injectable()
export class UserToolsService {
  private customToolsFilePath: string;
  private customToolsDirectoryPath: string;

  constructor(
    @inject('OAuthManager') private oauthManager: OAuthManager,
    @inject('ToolRegistry') private toolRegistry: ToolRegistry,
    @inject('StorageManager') private storageManager: StorageManager
  ) {
    // Initialize custom tools storage path using StorageManager
    this.customToolsFilePath = this.storageManager.getCustomToolsPath();
    this.customToolsDirectoryPath = this.storageManager.getCustomToolsDirectory();

    if (!fs.existsSync(this.customToolsDirectoryPath)) {
      fs.mkdirSync(this.customToolsDirectoryPath, { recursive: true });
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

  private getCodeFileExtension(language?: string): string {
    const normalized = (language || '').toLowerCase();
    if (normalized.includes('typescript') || normalized === 'ts') return 'ts';
    if (normalized.includes('javascript') || normalized.includes('node') || normalized === 'js') {
      return 'js';
    }
    if (normalized.includes('python') || normalized === 'py') return 'py';
    if (normalized.includes('bash') || normalized.includes('shell') || normalized === 'sh') {
      return 'sh';
    }
    return 'ts';
  }

  private persistToolCode(toolId: string, code: string, language?: string): string {
    const extension = this.getCodeFileExtension(language);
    const filePath = path.join(this.customToolsDirectoryPath, `${toolId}.${extension}`);
    try {
      fs.writeFileSync(filePath, code ?? '', 'utf8');
      return filePath;
    } catch (error) {
      console.error(`Failed to write code file for tool ${toolId}:`, error);
      throw new Error('Failed to persist tool code');
    }
  }

  private readToolCode(filePath?: string): string {
    if (!filePath) return '';
    try {
      return fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      console.warn(`Failed to read tool code from ${filePath}:`, error);
      return '';
    }
  }

  private deleteToolCodeFile(filePath?: string): void {
    if (!filePath) return;
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (error) {
      console.warn(`Failed to delete tool code file ${filePath}:`, error);
    }
  }

  private resolveToolType(rawType: any): CustomToolType {
    if (!rawType) return 'code';
    const normalized = String(rawType).toLowerCase();

    if (['browser', 'web', 'web_automation', 'web-automation', 'automation'].includes(normalized)) {
      return 'browser';
    }

    // Treat script/cli/etc as standard code execution tools
    return 'code';
  }

  private normalizeToolRecord(tool: StoredCustomTool): CustomTool {
    const type = this.resolveToolType(tool.type);
    const metadata = {
      ...(tool.metadata || {}),
    } as Record<string, any>;

    if (metadata.securityNotes && !metadata.security) {
      metadata.security = metadata.securityNotes;
    }
    if (metadata.setupNotes && !metadata.setup) {
      metadata.setup = metadata.setupNotes;
    }
    delete metadata.securityNotes;
    delete metadata.setupNotes;

    metadata.type = type;
    metadata.createdAt = metadata.createdAt || new Date().toISOString();
    metadata.updatedAt = metadata.updatedAt || metadata.createdAt;
    metadata.setup = metadata.setup || tool.integrationInstructions || '';
    metadata.security = metadata.security || '';
    metadata.browserStartUrl = metadata.browserStartUrl || '';
    metadata.browserWorkflow = metadata.browserWorkflow || '';

    if (tool.inputSchema !== undefined && metadata.inputSchema === undefined) {
      metadata.inputSchema = tool.inputSchema;
    }

    if (tool.outputSchema !== undefined && metadata.outputSchema === undefined) {
      metadata.outputSchema = tool.outputSchema;
    }

    const resolvedToolCode =
      type === 'code'
        ? this.readToolCode(tool.codeFilePath) || tool.toolCode || ''
        : tool.toolCode || '';

    return {
      ...tool,
      type,
      toolCode: resolvedToolCode,
      integrationInstructions: tool.integrationInstructions || metadata.setup || '',
      testCases: Array.isArray(tool.testCases) ? tool.testCases : [],
      metadata: {
        ...metadata,
        createdAt: metadata.createdAt || new Date().toISOString(),
        updatedAt: metadata.updatedAt || new Date().toISOString()
      },
      inputSchema: tool.inputSchema ?? metadata.inputSchema,
      outputSchema: tool.outputSchema ?? metadata.outputSchema,
    };
  }

  private normalizeCustomToolPayload(input: any): NormalizedCustomToolPayload {
    const metadata = { ...(input?.metadata || {}) };

    const normalizeStringField = (targetKey: string, fallbackKeys: string[]) => {
      if (metadata[targetKey]) return;
      for (const key of fallbackKeys) {
        if (typeof input?.[key] === 'string' && input[key].trim().length > 0) {
          metadata[targetKey] = input[key];
          return;
        }
      }
    };

    normalizeStringField('name', ['name', 'title']);
    normalizeStringField('description', ['description']);
    normalizeStringField('category', ['category']);
    normalizeStringField('language', ['language']);
    normalizeStringField('security', ['security', 'securityNotes']);
    normalizeStringField('setup', ['setup', 'setupNotes']);
    normalizeStringField('browserStartUrl', ['startUrl', 'start_url']);
    normalizeStringField('browserWorkflow', ['steps', 'workflow']);

    metadata.type = this.resolveToolType(metadata.type || input?.type);

    if (input?.maxTimeout && Number.isFinite(Number(input.maxTimeout))) {
      metadata.maxTimeout = Number(input.maxTimeout);
    }

    const toolCode =
      typeof input?.toolCode === 'string'
        ? input.toolCode
        : typeof input?.code === 'string'
          ? input.code
          : '';

    const integrationInstructions =
      typeof input?.integrationInstructions === 'string'
        ? input.integrationInstructions
        : typeof input?.setup === 'string'
          ? input.setup
          : typeof metadata?.setup === 'string'
            ? metadata.setup
            : '';

    if (!metadata.setup && integrationInstructions) {
      metadata.setup = integrationInstructions;
    }

    const testCases = Array.isArray(input?.testCases) ? input.testCases : [];

    const hasInputSchema = Object.prototype.hasOwnProperty.call(input, 'inputSchema');
    const hasOutputSchema = Object.prototype.hasOwnProperty.call(input, 'outputSchema');
    const inputSchema = input?.inputSchema ?? metadata?.inputSchema;
    const outputSchema = input?.outputSchema ?? metadata?.outputSchema;

    if (inputSchema !== undefined) {
      metadata.inputSchema = inputSchema;
    }

    if (outputSchema !== undefined) {
      metadata.outputSchema = outputSchema;
    }

    return {
      metadata,
      toolCode,
      integrationInstructions,
      testCases,
      inputSchema,
      outputSchema,
      hasToolCode:
        Object.prototype.hasOwnProperty.call(input || {}, 'toolCode') ||
        Object.prototype.hasOwnProperty.call(input || {}, 'code'),
      hasIntegration:
        Object.prototype.hasOwnProperty.call(input || {}, 'integrationInstructions') ||
        Object.prototype.hasOwnProperty.call(input || {}, 'setup') ||
        Object.prototype.hasOwnProperty.call(input?.metadata || {}, 'setup') ||
        Object.prototype.hasOwnProperty.call(input?.metadata || {}, 'setupNotes'),
      hasTestCases: Array.isArray(input?.testCases),
      hasInputSchema,
      hasOutputSchema,
    };
  }

  async saveCustomTool(userId: string, createToolResult: any): Promise<CustomTool> {
    const storage = this.loadCustomToolsStorage();
    
    if (!storage[userId]) {
      storage[userId] = {};
    }

    const toolId = `custom_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const normalized = this.normalizeCustomToolPayload(createToolResult);
    const metadata = normalized.metadata;

    const createdAt = new Date().toISOString();

    const resolvedType = this.resolveToolType(metadata.type);

    const storedMetadata: Record<string, any> = {
      createdAt,
      updatedAt: createdAt,
      maxTimeout: metadata.maxTimeout,
      language: metadata.language,
      replayMode: metadata.replayMode,
      security: metadata.security,
      setup: metadata.setup || normalized.integrationInstructions,
      browserStartUrl: metadata.browserStartUrl,
      browserWorkflow: metadata.browserWorkflow,
      ...metadata,
      type: resolvedType,
    };

    delete storedMetadata.securityNotes;
    delete storedMetadata.setupNotes;

    const storedTool: StoredCustomTool = {
      id: toolId,
      name: metadata.name || 'Unnamed Tool',
      description: metadata.description || 'Custom tool created via MCP',
      type: resolvedType,
      category: metadata.category || 'custom',
      integrationInstructions: normalized.integrationInstructions,
      testCases: normalized.testCases,
      metadata: storedMetadata as CustomTool['metadata'],
      inputSchema: normalized.inputSchema,
      outputSchema: normalized.outputSchema,
    };

    if (resolvedType === 'code') {
      storedTool.codeFilePath = this.persistToolCode(
        toolId,
        normalized.toolCode,
        storedMetadata.language
      );
    } else {
      storedTool.toolCode = normalized.toolCode;
    }

    storage[userId][toolId] = storedTool;
    this.saveCustomToolsStorage(storage);

    const normalizedTool = this.normalizeToolRecord(storedTool);
    console.log(`💾 [USER-TOOLS] Saved custom tool: ${normalizedTool.name} (${toolId})`);
    return normalizedTool;
  }

  async updateCustomTool(userId: string, toolId: string, update: any): Promise<CustomTool> {
    const storage = this.loadCustomToolsStorage();
    const existing = storage[userId]?.[toolId];

    if (!existing) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    const normalized = this.normalizeCustomToolPayload(update);
    const metadata = normalized.metadata;

    const nextType = metadata.type
      ? this.resolveToolType(metadata.type)
      : this.resolveToolType(existing.type) || existing.type || 'custom';

    const updatedMetadata: Record<string, any> = {
      ...existing.metadata,
      ...metadata,
      type: nextType,
      createdAt: existing.metadata?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (updatedMetadata.securityNotes && !updatedMetadata.security) {
      updatedMetadata.security = updatedMetadata.securityNotes;
    }
    if (updatedMetadata.setupNotes && !updatedMetadata.setup) {
      updatedMetadata.setup = updatedMetadata.setupNotes;
    }
    if (!updatedMetadata.setup) {
      const existingSetup = existing.metadata?.setup || existing.metadata?.setupNotes;
      updatedMetadata.setup =
        normalized.hasIntegration || normalized.integrationInstructions
          ? normalized.integrationInstructions
          : existing.integrationInstructions || existingSetup || '';
    }
    if (!updatedMetadata.security) {
      updatedMetadata.security = existing.metadata?.security || existing.metadata?.securityNotes || '';
    }
    delete updatedMetadata.securityNotes;
    delete updatedMetadata.setupNotes;

    const updatedTool: StoredCustomTool = {
      id: existing.id,
      name: metadata.name || existing.name,
      description: metadata.description || existing.description,
      type: nextType,
      category: metadata.category || existing.category,
      integrationInstructions:
        normalized.hasIntegration || normalized.integrationInstructions
          ? normalized.integrationInstructions
          : existing.integrationInstructions,
      testCases:
        normalized.hasTestCases ? normalized.testCases : existing.testCases,
      metadata: updatedMetadata as CustomTool['metadata'],
      inputSchema:
        normalized.hasInputSchema ? normalized.inputSchema : existing.inputSchema,
      outputSchema:
        normalized.hasOutputSchema ? normalized.outputSchema : existing.outputSchema,
    };

    if (nextType === 'code') {
      if (normalized.hasToolCode) {
        updatedTool.codeFilePath = this.persistToolCode(
          toolId,
          normalized.toolCode,
          updatedMetadata.language || existing.metadata?.language
        );
      } else if (existing.codeFilePath) {
        updatedTool.codeFilePath = existing.codeFilePath;
      } else if (existing.toolCode) {
        updatedTool.codeFilePath = this.persistToolCode(
          toolId,
          existing.toolCode,
          updatedMetadata.language || existing.metadata?.language
        );
      }
    } else {
      updatedTool.toolCode = normalized.hasToolCode
        ? normalized.toolCode
        : existing.toolCode || this.readToolCode(existing.codeFilePath);

      if (existing.type === 'code') {
        this.deleteToolCodeFile(existing.codeFilePath);
      }
      updatedTool.codeFilePath = undefined;
    }

    storage[userId][toolId] = updatedTool;
    this.saveCustomToolsStorage(storage);

    const normalizedTool = this.normalizeToolRecord(updatedTool);
    console.log(`🛠️ [USER-TOOLS] Updated custom tool: ${normalizedTool.name} (${toolId})`);
    return normalizedTool;
  }

  async getCustomTools(userId: string): Promise<CustomTool[]> {
    const storage = this.loadCustomToolsStorage();
    const userTools = storage[userId] || {};
    return Object.values(userTools)
      .map(tool => this.normalizeToolRecord(tool))
      .sort(
        (a, b) =>
          new Date(b.metadata.createdAt).getTime() - new Date(a.metadata.createdAt).getTime()
      );
  }

  async getCustomTool(userId: string, toolId: string): Promise<CustomTool | null> {
    const storage = this.loadCustomToolsStorage();
    const tool = storage[userId]?.[toolId];
    return tool ? this.normalizeToolRecord(tool) : null;
  }

  async deleteCustomTool(userId: string, toolId: string): Promise<boolean> {
    const storage = this.loadCustomToolsStorage();
    
    if (!storage[userId]?.[toolId]) {
      return false;
    }

    const toolEntry = storage[userId][toolId];
    const toolName = toolEntry.name;
    const codeFilePath = toolEntry.codeFilePath;
    delete storage[userId][toolId];

    // Clean up empty user entries
    if (Object.keys(storage[userId]).length === 0) {
      delete storage[userId];
    }

    this.saveCustomToolsStorage(storage);
    this.deleteToolCodeFile(codeFilePath);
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
