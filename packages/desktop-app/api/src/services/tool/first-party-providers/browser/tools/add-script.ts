import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { ChromeExtensionService } from '../../../../core/browser/chrome-extension-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

interface AddScriptArgs {
  name: string;
  code: string;
  matches: string[];
  excludeMatches?: string[];
  runAt?: 'document_start' | 'document_idle';
  enabled?: boolean;
  observeDom?: boolean;
  requiresDebugger?: boolean;
}

@singleton()
export class AddScriptTool extends BaseTool {
  constructor(
    @inject(ChromeExtensionService) private readonly chromeExtensionService: ChromeExtensionService
  ) {
    super();
  }

  get id(): string {
    return 'p1_browser_add_script';
  }

  get name(): string {
    return 'p1_browser_add_script';
  }

  get shortDescription(): string {
    return 'Add a user script to run on matching browser pages';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: AddScriptArgs): void {
    if (!args?.name || typeof args.name !== 'string') {
      throw new Error('name is required and must be a string');
    }
    if (!args?.code || typeof args.code !== 'string') {
      throw new Error('code is required and must be a string');
    }
    if (!Array.isArray(args.matches) || args.matches.length === 0) {
      throw new Error('matches is required and must be a non-empty array of strings');
    }
    if (args.excludeMatches && !Array.isArray(args.excludeMatches)) {
      throw new Error('excludeMatches must be an array of strings');
    }
    if (args.runAt && args.runAt !== 'document_start' && args.runAt !== 'document_idle') {
      throw new Error('runAt must be "document_start" or "document_idle"');
    }
    if (args.observeDom !== undefined && typeof args.observeDom !== 'boolean') {
      throw new Error('observeDom must be a boolean');
    }
    if (args.requiresDebugger !== undefined && typeof args.requiresDebugger !== 'boolean') {
      throw new Error('requiresDebugger must be a boolean');
    }
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const result = await this.chromeExtensionService.addUserScript({
        name: args.name,
        code: args.code,
        matches: args.matches,
        excludeMatches: args.excludeMatches,
        runAt: args.runAt,
        enabled: args.enabled,
        observeDom: args.observeDom,
        requiresDebugger: args.requiresDebugger,
        createdByAgentId: context?.agentId,
        createdBySessionId: context?.sessionId,
      });

      if (!result.success) {
        return this.createErrorResult(result.error || 'Failed to add user script');
      }

      return this.createSuccessResult({
        success: true,
        action: 'add_script',
        scriptId: result.scriptId,
        userScriptCount: result.userScriptCount,
        activeTabMatches: result.activeTabMatches,
      });
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }
}
