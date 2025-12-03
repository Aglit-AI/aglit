import { exec } from 'child_process';
import { promisify } from 'util';
import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { OSABrowserService } from './osa-browser-service';
import { OSABrowserSession, OSABrowserType } from './types';

const execAsync = promisify(exec);

/**
 * Bundle ID to OSABrowserType mapping
 */
const BUNDLE_ID_TO_BROWSER_TYPE: Record<string, OSABrowserType> = {
  'com.apple.safari': 'safari',
  'com.google.chrome': 'chrome',
  'org.mozilla.firefox': 'firefox',
  'com.microsoft.edgemac': 'edge',
};

/**
 * Cached default browser to avoid repeated lookups
 */
let cachedDefaultBrowser: OSABrowserType | null = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 60000; // 1 minute cache

/**
 * Detect the user's default browser on macOS
 * Returns the browser type or 'safari' as fallback (Safari is always available on macOS)
 */
async function detectDefaultBrowser(): Promise<OSABrowserType> {
  // Return cached value if fresh
  if (cachedDefaultBrowser && Date.now() - cacheTimestamp < CACHE_TTL_MS) {
    return cachedDefaultBrowser;
  }

  if (process.platform !== 'darwin') {
    return 'chrome'; // Non-macOS fallback
  }

  try {
    // Use Swift to get the default browser's bundle ID via NSWorkspace
    const swiftScript = `
import Foundation
import AppKit
if let url = URL(string: "https://example.com"),
   let appURL = NSWorkspace.shared.urlForApplication(toOpen: url) {
    print(Bundle(url: appURL)?.bundleIdentifier ?? "")
}
`;
    const tempFile = `/tmp/detect-default-browser-${Date.now()}.swift`;
    const fs = await import('fs');
    fs.writeFileSync(tempFile, swiftScript);

    try {
      const { stdout } = await execAsync(`swift ${tempFile}`, { timeout: 5000 });
      const bundleId = stdout.trim().toLowerCase();

      if (bundleId && BUNDLE_ID_TO_BROWSER_TYPE[bundleId]) {
        cachedDefaultBrowser = BUNDLE_ID_TO_BROWSER_TYPE[bundleId];
        cacheTimestamp = Date.now();
        console.log(`🍎 [OSABrowser] Detected default browser: ${cachedDefaultBrowser}`);
        return cachedDefaultBrowser;
      }
    } finally {
      try {
        fs.unlinkSync(tempFile);
      } catch {
        // Ignore cleanup errors
      }
    }
  } catch (error) {
    console.warn('⚠️ [OSABrowser] Failed to detect default browser:', error);
  }

  // Fallback to Safari (always available on macOS)
  cachedDefaultBrowser = 'safari';
  cacheTimestamp = Date.now();
  return cachedDefaultBrowser;
}

/**
 * Extract reason from tool args
 */
export function extractReasonFromArgs(args: Record<string, unknown>, defaultReason = ''): string {
  const candidates = [args?.reason, args?.x_aglit_ai_tool_reason];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return typeof defaultReason === 'string' && defaultReason.trim().length > 0
    ? defaultReason.trim()
    : 'OSA Browser action';
}

/**
 * Result type for OSA browser tool execution
 */
export interface OSABrowserToolRunResult {
  result: CallToolResult;
  sessionId?: string;
  skipCapture?: boolean;
}

/**
 * Base tool for OSA browser operations
 */
export abstract class BaseOSABrowserTool extends BaseTool {
  protected constructor(protected readonly osaBrowserService: OSABrowserService) {
    super();
  }

  /**
   * Normalize browser ID
   */
  protected normalizeBrowserId(value?: string): string {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed.length > 0 ? trimmed : 'default';
  }

  /**
   * Get browser ID from args or context
   */
  protected getBrowserId(args?: Record<string, any>, context?: ToolExecutionContext): string {
    if (args && typeof args.browserId === 'string' && args.browserId.trim().length > 0) {
      return args.browserId.trim();
    }
    if (context && typeof context.browserId === 'string' && context.browserId.trim().length > 0) {
      return context.browserId.trim();
    }
    const sessionId = context?.sessionId || `session-${Date.now()}`;
    return `osa-browser-${sessionId.replace(/[^a-zA-Z0-9]/g, '')}`;
  }

  /**
   * Resolve agent ID from args or context
   */
  protected resolveAgentId(args?: Record<string, any>, context?: ToolExecutionContext): string {
    const agentId = args?.agentId ?? context?.agentId;
    if (!agentId) {
      throw new Error('Agent ID is required for OSA browser session management');
    }
    return agentId;
  }

  /**
   * Get session for agent
   */
  protected getSessionForAgent(
    agentId: string,
    browserId: string,
    context?: ToolExecutionContext
  ): OSABrowserSession | undefined {
    return this.osaBrowserService.getSessionForAgent(agentId, context?.sessionId, browserId);
  }

  /**
   * Resolve browser type from args, defaulting to user's system default browser
   */
  protected async resolveBrowserType(args?: Record<string, any>): Promise<OSABrowserType> {
    const browserType = args?.browserType;
    if (
      browserType === 'chrome' ||
      browserType === 'safari' ||
      browserType === 'firefox' ||
      browserType === 'edge'
    ) {
      return browserType;
    }
    // Use the user's default browser instead of hardcoding Chrome
    return await detectDefaultBrowser();
  }

  /**
   * Resolve session, creating one if needed
   */
  protected async resolveSession(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    options: { required?: boolean; createIfMissing?: boolean } = {}
  ): Promise<{
    agentId: string;
    browserId: string;
    browserType: OSABrowserType;
    session?: OSABrowserSession;
  }> {
    const { required = true, createIfMissing = false } = options;
    const agentId = this.resolveAgentId(args, context);
    const browserId = this.getBrowserId(args, context);
    const browserType = await this.resolveBrowserType(args);

    let session = this.getSessionForAgent(agentId, browserId, context);

    if (!session && createIfMissing) {
      const sessionId = context?.sessionId || this.osaBrowserService.generateSessionId();
      session = await this.osaBrowserService.getOrCreateSession(
        sessionId,
        browserId,
        agentId,
        browserType
      );
    }

    if (required && !session) {
      throw new Error(
        `No active OSA browser session found. Run the osa_browser_navigate tool first.`
      );
    }

    return { agentId, browserId, browserType, session };
  }

  /**
   * Build action summary message
   */
  protected buildActionSummary(params: {
    actionLabel: string;
    browserId: string;
    browserType: OSABrowserType;
    url?: string;
    title?: string;
    reasonText?: string | null;
    detailLines?: string[];
  }): string {
    const { actionLabel, browserId, browserType, url, title, reasonText, detailLines } = params;

    const lines: string[] = [
      `**OSA Browser Action: ${actionLabel}**`,
      `• Browser: ${browserType} (${browserId})`,
    ];

    if (url) {
      lines.push(`• URL: ${url}`);
    }
    if (title) {
      lines.push(`• Title: ${title}`);
    }
    if (reasonText && reasonText.trim().length > 0) {
      lines.push(`• Reason: ${reasonText.trim()}`);
    }
    if (Array.isArray(detailLines)) {
      for (const detail of detailLines) {
        if (detail && detail.trim().length > 0) {
          lines.push(`• ${detail.trim()}`);
        }
      }
    }

    return lines.join('\n');
  }

  /**
   * Abstract method for tool-specific execution
   */
  protected abstract executeWithOSABrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<OSABrowserToolRunResult>;

  /**
   * Main execute method
   */
  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const runResult = await this.executeWithOSABrowser(args, context);
    return runResult.result;
  }
}
