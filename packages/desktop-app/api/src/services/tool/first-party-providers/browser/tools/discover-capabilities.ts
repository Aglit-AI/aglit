import type { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { ExecuteJavaScriptTool } from './execute-javascript';
import {
  allowedOrigin,
  buildProbe,
  DiscoveryCache,
  discoveryResult,
} from '../capability-discovery';

/** Fixed read-only discovery over the existing owned browser and JavaScript bridge. */
@singleton()
export class DiscoverCapabilitiesTool extends BaseTool {
  private readonly cache = new DiscoveryCache();
  constructor(@inject('BrowserService') private readonly browserService: BrowserService) {
    super();
  }
  get id() {
    return 'p1_browser_discover_capabilities';
  }
  get name() {
    return this.id;
  }
  validateArgs(args: Record<string, any>) {
    // Direct/internal callers get the same strict boundary as the generated schema.
    if (
      Object.keys(args).some(
        k =>
          ![
            'action',
            'tab_id',
            'windowId',
            'browserProfileId',
            'browserType',
            'agentId',
            'sessionId',
            'appId',
            'tabId',
            'reason',
            'x_aglit_ai_tool_reason',
            'x_aglit_ai_tool_approval_image',
          ].includes(k)
      )
    ) {
      throw new Error('Unknown discovery input');
    }
    if (
      args.action !== 'discover_capabilities' ||
      !Number.isSafeInteger(args.tab_id) ||
      args.tab_id < 0 ||
      (args.tabId !== undefined && args.tabId !== args.tab_id)
    ) {
      throw new Error('discover_capabilities requires a nonnegative integer tab_id');
    }
  }
  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    this.validateArgs(args);
    if (!context?.sessionId || !context.agentId)
      return this.createErrorResult('Discovery requires the existing agent session');
    const tabId = args.tab_id;
    const ensured = await this.browserService.ensureSessionForAgent({
      sessionId: context.sessionId,
      agentId: context.agentId,
      windowId: args.windowId ?? context.windowId,
      browserProfileId: args.browserProfileId,
      tabId,
      suppressControlIndicator:
        context.isRemoteSession === true || context.suppressControlIndicator === true,
    });
    const tabs = await this.browserService.getAllPages(context.sessionId);
    const tab = tabs.find(t => t.tabId === tabId);
    const url = tab?.url;
    if (!url || !allowedOrigin(url))
      return this.createErrorResult('Discovery only supports an existing owned public HTTPS tab');
    const origin = allowedOrigin(url)!;
    const scope = JSON.stringify([
      context.agentId,
      context.sessionId,
      ensured.windowId,
      args.browserProfileId ?? '',
    ]);
    const cached = this.cache.get(scope, origin);
    let raw: any = null;
    try {
      const probe = await container.resolve(ExecuteJavaScriptTool).execute(
        {
          code: buildProbe(origin, !!cached),
          tabId,
          windowId: ensured.windowId,
          timeout: 20000,
          auto_download_data_url: false,
          reason: 'Read website capability metadata',
        },
        context
      );
      if (!probe.isError) {
        const shaped = probe.structuredContent as Record<string, any> | undefined;
        raw = shaped?.result?.result;
        if (raw === undefined) {
          const text = Array.isArray(probe.content)
            ? probe.content.find(c => c?.type === 'text' && typeof c.text === 'string')
            : undefined;
          if (text) raw = JSON.parse(text.text).result;
        }
        if (typeof raw === 'string') raw = JSON.parse(raw);
      }
    } catch {
      /* Bridge/CSP/API absence still returns known recipes and fallback. */
    }
    // Verify the target again after async reads; discard results from a navigation race.
    const current = (await this.browserService.getAllPages(context.sessionId)).find(
      t => t.tabId === tabId
    );
    if (current?.url !== url || raw?.navigationMismatch) {
      return this.createErrorResult(
        'Tab navigated during discovery; inspect current state before retrying'
      );
    }
    if (Array.isArray(raw?.stages) && !cached) this.cache.set(scope, origin, raw.stages);
    const result = discoveryResult(url, raw, cached);
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      isError: false,
      structuredContent: result,
      _meta: {
        action: 'discover_capabilities',
        agentId: context.agentId,
        tabId,
        windowId: ensured.windowId,
        displayName: 'Discover website capabilities',
        actionLabel: 'Read capability metadata',
        website: origin,
      },
    };
  }
}
