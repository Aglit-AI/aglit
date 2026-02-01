import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { ChromeExtensionService } from '../../../../core/browser/chrome-extension-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

interface UpdateScriptArgs {
  scriptId: string;
  name?: string;
  code?: string;
  matches?: string[];
  excludeMatches?: string[];
  runAt?: 'document_start' | 'document_idle';
  enabled?: boolean;
  observeDom?: boolean;
  requiresDebugger?: boolean;
}

@singleton()
export class UpdateScriptTool extends BaseTool {
  constructor(
    @inject(ChromeExtensionService) private readonly chromeExtensionService: ChromeExtensionService
  ) {
    super();
  }

  get id(): string {
    return 'p1_browser_update_script';
  }

  get name(): string {
    return 'p1_browser_update_script';
  }

  get shortDescription(): string {
    return 'Update an existing user script for matching browser pages';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: UpdateScriptArgs): void {
    if (!args?.scriptId || typeof args.scriptId !== 'string') {
      throw new Error('scriptId is required and must be a string');
    }

    const hasUpdate =
      'name' in args ||
      'code' in args ||
      'matches' in args ||
      'excludeMatches' in args ||
      'runAt' in args ||
      'enabled' in args ||
      'observeDom' in args;

    if (!hasUpdate) {
      throw new Error('At least one script field must be provided to update');
    }

    if (args.name !== undefined && typeof args.name !== 'string') {
      throw new Error('name must be a string');
    }
    if (args.code !== undefined && typeof args.code !== 'string') {
      throw new Error('code must be a string');
    }
    if (args.matches !== undefined) {
      if (!Array.isArray(args.matches) || args.matches.length === 0) {
        throw new Error('matches must be a non-empty array of strings');
      }
    }
    if (args.excludeMatches !== undefined && !Array.isArray(args.excludeMatches)) {
      throw new Error('excludeMatches must be an array of strings');
    }
    if (args.runAt && args.runAt !== 'document_start' && args.runAt !== 'document_idle') {
      throw new Error('runAt must be "document_start" or "document_idle"');
    }
    if (args.enabled !== undefined && typeof args.enabled !== 'boolean') {
      throw new Error('enabled must be a boolean');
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
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const result = await this.chromeExtensionService.updateUserScript({
        scriptId: args.scriptId,
        name: args.name,
        code: args.code,
        matches: args.matches,
        excludeMatches: args.excludeMatches,
        runAt: args.runAt,
        enabled: args.enabled,
        observeDom: args.observeDom,
        requiresDebugger: args.requiresDebugger,
      });

      if (!result.success) {
        return this.createErrorResult(result.error || 'Failed to update user script');
      }

      return this.createSuccessResult({
        success: true,
        action: 'update_script',
        scriptId: result.scriptId ?? args.scriptId,
        userScriptCount: result.userScriptCount,
        activeTabMatches: result.activeTabMatches,
      });
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }
}
