import { CallToolResult, CREATE_TOOL_INPUT_SCHEMA, ExtendedJSONSchema, ToolBuilderRequest } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-registry';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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
 * Tool for creating runnable custom tools under ~/.aglit-ai/tools/<tool-id>/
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
    return 'Create a new tool under ~/.aglit-ai/tools/<tool-id>/. For scripts supply JavaScript code; for browser automations provide recorded WAP actions. Always test the generated files afterwards.';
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

  async execute(rawArgs: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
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

      const creation = this.writeToolFiles({
        name,
        description,
        category,
        type,
        script,
        webAutomation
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
  }): WriteToolResult {
    const homeDir = os.homedir();
    const toolsRoot = path.join(homeDir, '.aglit-ai', 'tools');
    fs.mkdirSync(toolsRoot, { recursive: true });

    const toolId = this.generateToolId(params.name, toolsRoot);
    const toolPath = path.join(toolsRoot, toolId);
    fs.mkdirSync(toolPath, { recursive: true });

    const createdFiles: string[] = [];
    const notes: string[] = [];

    let entryPoint = '';
    let metadata: Record<string, unknown> = {
      name: params.name,
      description: params.description,
      category: params.category,
      type: params.type
    };

    if (params.type === 'script') {
      if (!params.script) {
        throw new Error('Script configuration missing - provide script.code when type=script.');
      }
      const scriptConfig = params.script;
      const implementationDir = path.join(toolPath, 'implementation');
      fs.mkdirSync(implementationDir, { recursive: true });

      const mainJsPath = path.join(implementationDir, 'main.js');
      fs.writeFileSync(mainJsPath, `${scriptConfig.code}\n`, 'utf-8');
      createdFiles.push('implementation/main.js');

      const mainShPath = path.join(toolPath, 'main.sh');
      fs.writeFileSync(mainShPath, this.buildLauncherScript('node "$SCRIPT_DIR/implementation/main.js" "$@"'), { mode: 0o755 });
      createdFiles.push('main.sh');
      entryPoint = 'main.sh';

      metadata = {
        ...metadata,
        inputSchema: sanitizeSchema(scriptConfig.parameters) || { type: 'object', properties: {} },
        outputSchema: sanitizeSchema(scriptConfig.outputs) || { type: 'object', properties: {} },
        language: scriptConfig.language || 'javascript',
        maxTimeout: scriptConfig.maxTimeout || 30000
      };

      notes.push('Edit implementation/main.js to customize behaviour. main.sh already invokes it with Node.js.');
    } else {
      if (!params.webAutomation) {
        throw new Error('webAutomation configuration missing - provide wapActions when type=web_automation.');
      }
      const automationConfig = params.webAutomation;
      const workflowPath = path.join(toolPath, 'workflow.json');
      const workflowPayload = {
        actions: automationConfig.wapActions,
        replayMode: automationConfig.replayMode || 'smart',
        parameters: sanitizeSchema(automationConfig.parameters) || { type: 'object', properties: {} },
        selectors: automationConfig.selectors || {},
        baseUrl: automationConfig.baseUrl || '',
        maxTimeout: automationConfig.maxTimeout || 60000
      };
      fs.writeFileSync(workflowPath, JSON.stringify(workflowPayload, null, 2), 'utf-8');
      createdFiles.push('workflow.json');

      const mainShPath = path.join(toolPath, 'main.sh');
      const scriptBody = [
        'WORKFLOW_FILE="$SCRIPT_DIR/workflow.json"',
        'echo "Replay the workflow defined in $WORKFLOW_FILE using your preferred browser automation runner."',
        'echo "This scaffold does not execute actions automatically."'
      ].join('\n');
      fs.writeFileSync(mainShPath, this.buildLauncherScript(scriptBody, false), { mode: 0o755 });
      createdFiles.push('main.sh');
      entryPoint = 'main.sh';

      metadata = {
        ...metadata,
        workflowPath: 'workflow.json',
        replayMode: workflowPayload.replayMode,
        baseUrl: workflowPayload.baseUrl,
        maxTimeout: workflowPayload.maxTimeout
      };

      notes.push('Implement browser automation by consuming workflow.json inside main.sh or replace the entrypoint with your own runner.');
    }

    const metadataPath = path.join(toolPath, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    createdFiles.push('metadata.json');

    notes.push('Run update_tool to iterate on main.sh or implementation files.');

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

  private buildLauncherScript(command: string, setEpipe = true): string {
    const header = ['#!/bin/bash'];
    header.push('set -euo pipefail');
    if (setEpipe) {
      header.push('IFS=$\'\n\'');
    }
    header.push('SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"');
    header.push(command);
    return `${header.join('\n')}\n`;
  }

  private generateToolId(name: string, toolsRoot: string): string {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      || 'tool';

    let candidate = base;
    let counter = 1;
    while (fs.existsSync(path.join(toolsRoot, candidate))) {
      counter += 1;
      candidate = `${base}-${counter}`;
    }
    return candidate;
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
