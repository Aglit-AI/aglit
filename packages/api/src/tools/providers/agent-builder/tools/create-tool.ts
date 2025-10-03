import { CallToolResult, CREATE_TOOL_INPUT_SCHEMA, ExtendedJSONSchema, ToolBuilderRequest } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-registry';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { ensureToolDirectory, sanitizeSessionId, ToolDirectoryInfo } from '../../../../utils/tool-filesystem';

type WriteToolResult = {
  toolId: string;
  toolPath: string;
  entryPoint: string;
  type: 'script' | 'web_automation';
  createdFiles: string[];
  metadata: Record<string, unknown>;
  notes: string[];
};

/**
 * Tool for creating runnable custom tools under ~/.aglit-ai/tools/<session-id>/<tool-id>/
 * Supports script-based tools (Node.js) and web automation workflows.
 */
export class CreateToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'create_tool';
  }

  get name(): string {
    return 'Create Tool';
  }

  get description(): string {
    return 'Create a new tool under ~/.aglit-ai/tools/<session-id>/<tool-id>/. For scripts supply JavaScript code for main.js; for browser automations provide recorded WAP actions to seed main.actions. Always test the generated files afterwards.';
  }

  get shortDescription(): string {
    return 'Create runnable custom tools on disk';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'Automation'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema() {
    return CREATE_TOOL_INPUT_SCHEMA as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        toolId: { type: 'string', description: 'Directory name created for the tool' },
        toolPath: { type: 'string', description: 'Absolute path where the tool files were written' },
        entryPoint: { type: 'string', description: 'Primary script that should be executed to run the tool' },
        type: { type: 'string', enum: ['script', 'web_automation'], description: 'Created tool type' },
        createdFiles: { type: 'array', items: { type: 'string' }, description: 'Files generated on disk' },
        metadata: { type: 'object', description: 'Captured metadata about the new tool (schemas, configuration)' },
        notes: { type: 'array', items: { type: 'string' }, description: 'Helpful follow-up instructions for the user' }
      },
      required: ['toolId', 'toolPath', 'entryPoint', 'type']
    };
  }

  async execute(rawArgs: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const args = rawArgs as ToolBuilderRequest;
      const { name, description, category, type, script, webAutomation } = args;

      if (!name || !description || !category || !type) {
        return this.createErrorResult('name, description, category, and type are required fields.');
      }

      if (type === 'script' && (!script || typeof script.code !== 'string' || !script.code.trim())) {
        return this.createErrorResult('script.code is required when type=script.');
      }

      if (type === 'web_automation' && (!webAutomation?.wapActions || !Array.isArray(webAutomation.wapActions) || webAutomation.wapActions.length === 0)) {
        return this.createErrorResult('webAutomation.wapActions must contain recorded actions when type=web_automation.');
      }

      const existingToolSummary = await this.getExistingToolSummary();
      const normalizedName = name.trim().toLowerCase();
      if (existingToolSummary.names.has(normalizedName)) {
        return this.createErrorResult(`A custom tool named "${name}" already exists. Choose a different name.`);
      }

      const creation = this.writeToolFiles({
        name,
        description,
        category,
        type,
        script,
        webAutomation,
        sessionId: context?.sessionId,
        existingToolIds: existingToolSummary.ids
      });

      const messageParts = [
        `Tool "${name}" created successfully`,
        `Tool ID: ${creation.toolId}`,
        `Type: ${creation.type}`,
        `Entry point: ${creation.entryPoint}`,
        `Location: ${creation.toolPath}`,
      ];

      if (creation.createdFiles.length) {
        messageParts.push('Files created:');
        creation.createdFiles.forEach(file => messageParts.push(`  - ${file}`));
      }

      if (creation.notes.length) {
        messageParts.push('\nNext steps:');
        creation.notes.forEach(note => messageParts.push(`  • ${note}`));
      }

      return this.createSuccessResult(creation, messageParts.join('\n'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create tool: ${message}`);
    }
  }

  private writeToolFiles(params: {
    name: string;
    description: string;
    category: string;
    type: string;
    script?: ToolBuilderRequest['script'];
    webAutomation?: ToolBuilderRequest['webAutomation'];
    sessionId?: string;
    existingToolIds: Set<string>;
  }): WriteToolResult {
    const homeDir = os.homedir();
    const toolsRoot = path.join(homeDir, '.aglit-ai', 'tools');
    fs.mkdirSync(toolsRoot, { recursive: true });

    const toolId = this.generateToolId(params.name, toolsRoot, params.sessionId, params.existingToolIds);
    params.existingToolIds.add(toolId);
    const preparedDir: ToolDirectoryInfo = ensureToolDirectory(toolId, params.sessionId);
    const { toolPath, sessionId } = preparedDir;

    const createdFiles: string[] = [];
    const notes: string[] = [];

    let entryPoint = '';
    let metadata: Record<string, unknown> = {
      name: params.name,
      description: params.description,
      category: params.category,
      type: params.type,
      sessionId,
      storagePath: `${sessionId}/${toolId}`,
    };

    if (params.type === 'script') {
      if (!params.script) {
        throw new Error('Script configuration missing - provide script.code when type=script.');
      }
      const scriptConfig = params.script;
      const mainShPath = path.join(toolPath, 'main.sh');
      fs.writeFileSync(mainShPath, `${scriptConfig.code}\n`, { encoding: 'utf-8', mode: 0o755 });
      createdFiles.push('main.sh');
      entryPoint = 'main.sh';

      metadata = {
        ...metadata,
        entryPoint,
        inputSchema: sanitizeSchema(scriptConfig.parameters) || { type: 'object', properties: {} },
        outputSchema: sanitizeSchema(scriptConfig.outputs) || { type: 'object', properties: {} },
        language: scriptConfig.language || 'bash',
        maxTimeout: scriptConfig.maxTimeout || 30000
      };

      notes.push('Edit main.sh to customize behaviour. It is executable and runs directly from the tool directory.');
    } else {
      if (!params.webAutomation) {
        throw new Error('webAutomation configuration missing - provide wapActions when type=web_automation.');
      }
      const automationConfig = params.webAutomation;
      const actionsPath = path.join(toolPath, 'main.actions');
      const actionsPayload = {
        version: 1,
        description: params.description,
        actions: automationConfig.wapActions || [],
        parameters: sanitizeSchema(automationConfig.parameters) || { type: 'object', properties: {} },
        selectors: automationConfig.selectors || {},
        baseUrl: automationConfig.baseUrl || '',
        maxTimeout: automationConfig.maxTimeout || 60000,
        notes: [
          'Each action receives (inputs, history). Reference previous results via history[index].output.*',
          'Populate the actions array with browser tool invocations and provide required inputs.'
        ]
      };
      fs.writeFileSync(actionsPath, JSON.stringify(actionsPayload, null, 2), 'utf-8');
      createdFiles.push('main.actions');
      entryPoint = 'main.actions';

      metadata = {
        ...metadata,
        entryPoint,
        actionsPath: 'main.actions',
        replayMode: actionsPayload.actions?.length ? (automationConfig.replayMode || 'smart') : undefined,
        baseUrl: actionsPayload.baseUrl,
        maxTimeout: actionsPayload.maxTimeout
      };

      notes.push('Populate main.actions with browser tool calls. Each action can reference prior outputs via the history object.');
    }

    const metadataPath = path.join(toolPath, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    createdFiles.push('metadata.json');

    notes.push('Use update_tool to iterate on the entry script or supporting assets within this folder.');

    return {
      toolId,
      toolPath,
      entryPoint,
      type: params.type as 'script' | 'web_automation',
      createdFiles,
      metadata,
      notes
    };
  }
  private generateToolId(name: string, toolsRoot: string, sessionId: string | undefined, existingToolIds: Set<string>): string {
    const sanitizedName = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      || 'tool';

    const namespace = sanitizedName ? `${sanitizedName}-` : '';
    const searchRoot = sessionId ? path.join(toolsRoot, sanitizeSessionId(sessionId)) : toolsRoot;
    fs.mkdirSync(searchRoot, { recursive: true });

    let candidate = '';
    do {
      candidate = `${namespace}${randomUUID()}`;
    } while (
      existingToolIds.has(candidate) ||
      fs.existsSync(path.join(searchRoot, candidate))
    );

    return candidate;
  }

  private async getExistingToolSummary(): Promise<{ ids: Set<string>; names: Set<string> }> {
    const ids = new Set<string>();
    const names = new Set<string>();

    if (!this.userToolsService || typeof this.userToolsService.getCustomTools !== 'function') {
      return { ids, names };
    }

    try {
      const tools = await this.userToolsService.getCustomTools('default-user');
      for (const tool of tools) {
        if (tool?.id) {
          ids.add(tool.id);
        }
        const toolName = tool?.tool?.name;
        if (toolName && typeof toolName === 'string') {
          names.add(toolName.trim().toLowerCase());
        }
      }
    } catch (error) {
      console.warn('[CreateToolTool] Failed to load existing tool summary:', error);
    }

    return { ids, names };
  }
}

function sanitizeSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  if (Array.isArray(schema)) {
    return schema.map(sanitizeSchema);
  }

  const {
    anyOf,
    allOf,
    oneOf,
    properties,
    items,
    additionalProperties,
    ...rest
  } = schema;

  const result: any = { ...rest };

  if (properties && typeof properties === 'object') {
    result.properties = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [key, sanitizeSchema(value)])
    );
  }

  if (typeof items !== 'undefined') {
    result.items = sanitizeSchema(items);
  }

  if (typeof additionalProperties === 'object') {
    result.additionalProperties = sanitizeSchema(additionalProperties);
  }

  return result;
}
