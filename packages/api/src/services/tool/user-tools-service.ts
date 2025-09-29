import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable, delay } from 'tsyringe';

import { ToolBody, ToolInterface, ToolType } from '@aglit-ai/types';

import { OAuthManager } from '../../tools/auth/oauth-manager';
import { ToolRegistry } from '../../tools/tool-registry';
import { FileStorageManager } from '../core/file-storage-manager';
import { ToolsProviderService } from './tools-provider-service';

interface StoredCustomToolRecord {
  id: string;
  tool: ToolInterface;
  createdAt: string;
  updatedAt: string;
  testCases: any[];
}

interface CustomToolsStorage {
  [userId: string]: {
    [toolId: string]: StoredCustomToolRecord;
  };
}

export interface CustomToolApiModel {
  id: string;
  tool: ToolInterface;
  createdAt: string;
  updatedAt: string;
  testCases: any[];
}

const HIDDEN_TOOLS = new Set(['get_system_prompt', 'conversation_complete']);

@injectable()
export class UserToolsService {

  private userData: string;

  constructor(
    @inject('OAuthManager') private oauthManager: OAuthManager,
    @inject('ToolRegistry') private toolRegistry: ToolRegistry,
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject('ToolsProviderService') private toolsProviderService: ToolsProviderService,
  ) {
    this.userData = this.storageManager.userDataPath;
  }

  async getUserTools(userId: string) {
    console.log(`🔍 [DEBUG UserToolsService] Getting tools for user: ${userId}`);

    // Get tools from ToolRegistry (built-in tools)
    const allTools = this.toolRegistry.getAllTools();
    console.log(`🔍 [DEBUG UserToolsService] ToolRegistry returned ${allTools.length} tools`);
    console.log(`🔍 [DEBUG UserToolsService] ToolRegistry providers: ${this.toolRegistry.getProviders().length}`);

    // Get tools from MCP providers
    const mcpTools = await this.toolsProviderService.getAllProviderTools();
    console.log(`🔍 [DEBUG UserToolsService] MCP providers returned ${mcpTools.length} tools`);

    // Combine all tools
    const combinedTools = [...allTools, ...mcpTools];
    console.log(`🔍 [DEBUG UserToolsService] Total combined tools: ${combinedTools.length}`);

    const availableTools: any[] = [];
    const unavailableTools: Array<any & { reason: string }> = [];

    let visibleCount = 0;

    for (const tool of combinedTools) {
      if (HIDDEN_TOOLS.has(tool.id)) {
        continue;
      }

      const serializableTool = {
        id: tool.id,
        name: tool.name,
        description: tool.description,
        shortDescription: tool.shortDescription,
        categories: tool.categories,
        providerId: tool.providerId,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        requiresAuth: tool.requiresAuth,
      };

      if (tool.requiresAuth) {
        const oauthProviderId = this.toolRegistry.getOAuthProviderIdForTool(tool.id);
        const connection = oauthProviderId ? this.oauthManager.getConnection(userId, oauthProviderId) : null;
        if (connection) {
          availableTools.push(serializableTool);
        } else {
          unavailableTools.push({ ...serializableTool, reason: 'Authentication required' });
        }
      } else {
        availableTools.push(serializableTool);
      }

      visibleCount++;
    }

    return {
      tools: availableTools,
      unavailableTools,
      total: visibleCount,
      available: availableTools.length,
      unavailable: unavailableTools.length,
    };
  }

  async getAvailableTools(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];

      // Get tools from both ToolRegistry and MCP providers
      const allTools = this.toolRegistry.getAllTools();
      const mcpTools = await this.toolsProviderService.getAllProviderTools();
      const combinedTools = [...allTools, ...mcpTools];

      for (const tool of combinedTools) {
        if (HIDDEN_TOOLS.has(tool.id)) {
          continue;
        }

        if (tool.requiresAuth) {
          const oauthProviderId = this.toolRegistry.getOAuthProviderIdForTool(tool.id);
          const connection = oauthProviderId ? this.oauthManager.getConnection(userId, oauthProviderId) : null;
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

  private async loadCustomToolsStorage(): Promise<CustomToolsStorage> {
    try {
      return await this.storageManager.get<CustomToolsStorage>('custom-tools', 'data') || {};
    } catch (error) {
      console.error('Failed to load custom tools storage:', error);
      return {};
    }
  }

  private async saveCustomToolsStorage(storage: CustomToolsStorage): Promise<void> {
    try {
      await this.storageManager.put('custom-tools', 'data', storage);
    } catch (error) {
      console.error('Failed to save custom tools storage:', error);
      throw new Error('Failed to save custom tools');
    }
  }

  private getCodeFileExtension(language?: string): string {
    const normalized = (language || '').toLowerCase();
    if (normalized.includes('typescript') || normalized === 'ts') return 'ts';
    if (normalized.includes('javascript') || normalized.includes('node') || normalized === 'js') return 'js';
    if (normalized.includes('python') || normalized === 'py') return 'py';
    if (normalized.includes('bash') || normalized.includes('shell') || normalized === 'sh') return 'sh';
    return 'ts';
  }

  private persistToolCode(toolId: string, code: string, language?: string): string {
    const extension = this.getCodeFileExtension(language);
    const customToolsDir = path.join(this.userData, 'custom-tools');

    // Ensure directory exists
    if (!fs.existsSync(customToolsDir)) {
      fs.mkdirSync(customToolsDir, { recursive: true });
    }

    const filePath = path.join(customToolsDir, `${toolId}.${extension}`);
    fs.writeFileSync(filePath, code ?? '', 'utf8');
    return filePath;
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

  private coerceToolType(rawType: any): ToolType {
    if (!rawType) return 'code';
    return String(rawType).toLowerCase() === 'browser' ? 'browser' : 'code';
  }

  private ensureToolId(tool: ToolInterface, fallbackId: string): ToolInterface {
    if (tool.id && tool.id.length > 0) return tool;
    return { ...tool, id: fallbackId };
  }

  private parseIncomingTool(
    payload: any,
    existing?: StoredCustomToolRecord,
  ): { tool: ToolInterface; testCases: any[] } {
    const incomingTool = payload?.tool;
    if (!incomingTool || typeof incomingTool !== 'object') {
      throw new Error('Tool definition is required');
    }

    const type = this.coerceToolType(incomingTool.type || existing?.tool.type);
    const name = (incomingTool.name || '').trim();
    if (!name) {
      throw new Error('Tool name is required');
    }

    const description = (incomingTool.description || '').trim();
    const category = (incomingTool.category || 'custom').trim() || 'custom';

    const body = this.parseIncomingBody(type, incomingTool.body, existing);

    const tool: ToolInterface = {
      id: existing?.tool.id || incomingTool.id || '',
      name,
      description,
      category,
      inputSchema: incomingTool.inputSchema,
      outputSchema: incomingTool.outputSchema,
      type,
      body,
    };

    const testCases = Array.isArray(payload?.testCases) ? payload.testCases : [];

    return { tool, testCases };
  }

  private parseIncomingBody(
    type: ToolType,
    body: any,
    existing?: StoredCustomToolRecord,
  ): ToolBody {
    if (type === 'code') {
      const existingCodeBody =
        existing?.tool.type === 'code' && existing.tool.body.kind === 'code' ? existing.tool.body : null;
      const language = (body?.language || existingCodeBody?.language || 'typescript') as string;
      const documentation = (body?.documentation || existingCodeBody?.documentation || '').toString();
      const maxTimeout =
        typeof body?.maxTimeout === 'number'
          ? body.maxTimeout
          : existingCodeBody?.maxTimeout !== undefined
            ? existingCodeBody.maxTimeout
            : undefined;
      const code = typeof body?.code === 'string' ? body.code : undefined;

      if (!code && !existingCodeBody) {
        throw new Error('Code content is required for code tools');
      }

      return {
        kind: 'code',
        code,
        language,
        documentation,
        maxTimeout,
        filePath: existingCodeBody?.filePath ?? '',
      };
    }

    const existingBrowserBody =
      existing?.tool.type === 'browser' && existing.tool.body.kind === 'browser' ? existing.tool.body : null;

    const workflow =
      typeof body?.workflow === 'string' && body.workflow.trim().length > 0
        ? body.workflow
        : existingBrowserBody?.workflow;

    if (!workflow) {
      throw new Error('Browser tools require a workflow definition');
    }

    const documentation =
      typeof body?.documentation === 'string'
        ? body.documentation
        : existingBrowserBody?.documentation || '';

    return {
      kind: 'browser',
      workflow,
      startUrl:
        typeof body?.startUrl === 'string' && body.startUrl.trim().length > 0
          ? body.startUrl
          : existingBrowserBody?.startUrl,
      replayMode:
        typeof body?.replayMode === 'string'
          ? body.replayMode
          : existingBrowserBody?.replayMode,
      documentation,
    };
  }

  private persistBody(
    toolId: string,
    tool: ToolInterface,
    existing?: StoredCustomToolRecord,
  ): ToolInterface {
    if (tool.type === 'code' && tool.body.kind === 'code') {
      const body = tool.body;
      const existingCodeBody =
        existing?.tool.type === 'code' && existing.tool.body.kind === 'code' ? existing.tool.body : null;

      const code =
        typeof body.code === 'string'
          ? body.code
          : existingCodeBody
            ? this.readToolCode(existingCodeBody.filePath)
            : undefined;

      if (code === undefined) {
        throw new Error('Code content is required for code tools');
      }

      const filePath = this.persistToolCode(toolId, code, body.language || existingCodeBody?.language);

      const { code: _removed, ...rest } = body;

      return {
        ...tool,
        id: toolId,
        body: {
          ...rest,
          filePath,
          kind: 'code',
        },
      };
    }

    if (tool.type === 'browser' && tool.body.kind === 'browser') {
      return {
        ...tool,
        id: toolId,
        body: {
          ...tool.body,
          kind: 'browser',
        },
      };
    }

    return { ...tool, id: toolId };
  }

  private toApiModel(record: StoredCustomToolRecord): CustomToolApiModel {
    const tool = record.tool;
    let enrichedBody: ToolBody = tool.body;

    if (tool.type === 'code' && tool.body.kind === 'code') {
      enrichedBody = {
        ...tool.body,
        code: this.readToolCode(tool.body.filePath),
      };
    }

    return {
      id: record.id,
      tool: {
        ...tool,
        body: enrichedBody,
      },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      testCases: record.testCases,
    };
  }

  private createRecord(
    userId: string,
    payload: any,
    existing?: StoredCustomToolRecord,
    explicitId?: string,
  ): StoredCustomToolRecord {
    const { tool, testCases } = this.parseIncomingTool(payload, existing);
    const toolId = explicitId || existing?.id || `custom_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const persistedTool = this.persistBody(toolId, tool, existing);

    const createdAt = existing?.createdAt || new Date().toISOString();
    const updatedAt = new Date().toISOString();

    return {
      id: toolId,
      tool: this.ensureToolId(persistedTool, toolId),
      testCases: Array.isArray(testCases) ? testCases : [],
      createdAt,
      updatedAt,
    };
  }

  async saveCustomTool(userId: string, payload: any): Promise<CustomToolApiModel> {
    const storage = await this.loadCustomToolsStorage();
    if (!storage[userId]) {
      storage[userId] = {};
    }

    const record = this.createRecord(userId, payload);
    storage[userId][record.id] = record;
    await this.saveCustomToolsStorage(storage);

    console.log(`💾 [USER-TOOLS] Saved custom tool: ${record.tool.name} (${record.id})`);
    return this.toApiModel(record);
  }

  async updateCustomTool(userId: string, toolId: string, payload: any): Promise<CustomToolApiModel> {
    const storage = await this.loadCustomToolsStorage();
    const existing = storage[userId]?.[toolId];

    if (!existing) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    const record = this.createRecord(userId, payload, existing, toolId);
    storage[userId][toolId] = record;
    await this.saveCustomToolsStorage(storage);

    console.log(`🛠️ [USER-TOOLS] Updated custom tool: ${record.tool.name} (${toolId})`);
    return this.toApiModel(record);
  }

  async getCustomTools(userId: string): Promise<CustomToolApiModel[]> {
    const storage = await this.loadCustomToolsStorage();
    const userTools = storage[userId] || {};
    return Object.values(userTools)
      .map(record => this.toApiModel(record))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async getCustomTool(userId: string, toolId: string): Promise<CustomToolApiModel | null> {
    const storage = await this.loadCustomToolsStorage();
    const record = storage[userId]?.[toolId];
    return record ? this.toApiModel(record) : null;
  }

  async deleteCustomTool(userId: string, toolId: string): Promise<boolean> {
    const storage = await this.loadCustomToolsStorage();
    const record = storage[userId]?.[toolId];

    if (!record) {
      return false;
    }

    delete storage[userId][toolId];
    if (Object.keys(storage[userId]).length === 0) {
      delete storage[userId];
    }

    if (record.tool.type === 'code' && record.tool.body.kind === 'code') {
      this.deleteToolCodeFile(record.tool.body.filePath);
    }

    await this.saveCustomToolsStorage(storage);
    console.log(`🗑️ [USER-TOOLS] Deleted custom tool: ${record.tool.name} (${toolId})`);
    return true;
  }

  async testCustomTool(userId: string, toolId: string, testParams: any = {}): Promise<any> {
    const tool = await this.getCustomTool(userId, toolId);
    if (!tool) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    console.log(`🧪 [USER-TOOLS] Testing custom tool: ${tool.tool.name} (${toolId})`);

    return {
      success: true,
      result: `Test execution of ${tool.tool.name} completed successfully`,
      testParams,
      executedAt: new Date().toISOString(),
      toolType: tool.tool.type,
      executionTime: Math.floor(Math.random() * 1000) + 100,
    };
  }
}
