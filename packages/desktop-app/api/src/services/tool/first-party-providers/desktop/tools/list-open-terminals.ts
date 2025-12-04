import { CallToolResult, DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';
import { DesktopAutomationTerminalProvider } from '../../../../core/terminal/desktop-automation-terminal-provider';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { getAppIconBase64 } from '../../../../core/window';
import type { ExternalTerminalApp } from '../../../../core/terminal/terminal-provider-interface';
import { AgentManagementService } from '../../../../agent/agent-management-service';

/**
 * Map terminal app types to their bundle IDs
 */
const TERMINAL_BUNDLE_IDS: Record<ExternalTerminalApp, string> = {
  terminal: 'com.apple.Terminal',
  iterm2: 'com.googlecode.iterm2',
  warp: 'dev.warp.Warp-Stable',
  alacritty: 'org.alacritty',
  kitty: 'net.kovidgoyal.kitty',
};

function getTerminalBundleId(terminalApp: ExternalTerminalApp | undefined): string {
  return terminalApp ? TERMINAL_BUNDLE_IDS[terminalApp] || 'com.apple.Terminal' : 'com.apple.Terminal';
}

/**
 * List Open Terminals Tool
 *
 * Lists all open terminal windows on the system (Terminal.app, iTerm2, etc.)
 * allowing the agent to select and attach to an existing terminal.
 */
export class DesktopListTerminalsTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_desktop_list_terminals';
  }

  get name(): string {
    return 'p1_desktop_list_terminals';
  }

  get displayName(): string {
    return 'List Open Terminals';
  }

  get description(): string {
    return `List all open terminal windows on the system (Terminal.app, iTerm2, Warp, etc.).

Returns information about each terminal window including:
- Window ID (for use with attach/view tools)
- Terminal application name
- Window title (often shows current directory or command)
- Window position and size
- Whether it's the frontmost window

Use this tool to discover existing terminal windows before attaching to or controlling them.`;
  }

  get shortDescription(): string {
    return 'List open terminal windows';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Terminal', 'List'];
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        terminalApp: {
          type: 'string',
          enum: ['all', 'terminal', 'iterm2', 'warp', 'alacritty', 'kitty'],
          description: 'Filter by terminal application. Default: "all"',
          default: 'all',
        },
        terminalProfileId: {
          type: 'string',
          description:
            'Terminal profile ID to authorize external terminal access. Required for native terminal listings.',
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    if (
      args.terminalApp &&
      !['all', 'terminal', 'iterm2', 'warp', 'alacritty', 'kitty'].includes(args.terminalApp)
    ) {
      throw new Error(
        'terminalApp must be one of: all, terminal, iterm2, warp, alacritty, kitty'
      );
    }
    if (
      args.terminalProfileId !== undefined &&
      (typeof args.terminalProfileId !== 'string' || !args.terminalProfileId.trim())
    ) {
      throw new Error('terminalProfileId must be a non-empty string when provided.');
    }
  }

  private async resolveTerminalProfileId(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<string | undefined> {
    if (typeof args.terminalProfileId === 'string' && args.terminalProfileId.trim().length > 0) {
      return args.terminalProfileId.trim();
    }

    const contextProfile =
      typeof context?.toolContext?.securitySettings?.terminalProfileId === 'string'
        ? context.toolContext.securitySettings.terminalProfileId.trim()
        : undefined;
    if (contextProfile) {
      return contextProfile;
    }

    const agentId = context?.agentId;
    if (!agentId) {
      return undefined;
    }

    try {
      const agentManagementService =
        container.resolve<AgentManagementService>('AgentManagementService');
      const agent = await agentManagementService.getAgent(agentId);
      const agentProfileId = agent?.securityConfig?.terminalProfileId;
      if (typeof agentProfileId === 'string' && agentProfileId.trim().length > 0) {
        return agentProfileId.trim();
      }
    } catch (error) {
      console.warn('⚠️ [DesktopListTerminals] Failed to resolve agent terminal profile:', error);
    }

    return undefined;
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.validateArgs(args);

    try {
      const filter = args.terminalApp || 'all';
      const terminalProfileId = await this.resolveTerminalProfileId(args, context);
      const canListExternalTerminals =
        terminalProfileId === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;
      const warnings: string[] = [];
      if (!canListExternalTerminals) {
        warnings.push(
          'External terminal windows (Terminal.app, iTerm2, Warp, etc.) can only be listed when the agent uses the **No Sandbox** terminal profile.'
        );
      }

      // Collect all terminal sources
      interface TerminalEntry {
        type: 'pty' | 'osa' | 'window';
        id: string;
        terminalId?: string;
        sessionId?: string;
        windowId?: string;
        windowNumber?: number;
        terminalApp: string;
        appName: string;
        bundleId: string;
        title: string;
        isActive: boolean;
        isFrontmost?: boolean;
        bounds?: { x: number; y: number; width: number; height: number };
      }

      const allTerminals: TerminalEntry[] = [];

      // 1. Get PTY sessions from TerminalService (always available)
      try {
        const terminalService = container.resolve<TerminalService>('TerminalService');
        const ptySessions = terminalService.listSessions();

        for (const session of ptySessions) {
          if (filter === 'all' || filter === 'pty') {
            allTerminals.push({
              type: 'pty',
              id: session.terminalId,
              terminalId: session.terminalId,
              sessionId: session.sessionId,
              terminalApp: 'pty',
              appName: 'PTY Terminal',
              bundleId: 'com.aglit.pty',
              title: session.workingDirectory || session.terminalId,
              isActive: true, // PTY sessions are always active if they exist
            });
          }
        }
      } catch (err) {
        console.warn('⚠️ [DesktopListTerminals] Could not get PTY sessions:', err);
      }

      // 2. Get OSA terminal sessions (macOS only)
      if (process.platform === 'darwin' && canListExternalTerminals) {
        try {
          const osaTerminalProvider = container.resolve(DesktopAutomationTerminalProvider);

          // Get attached OSA sessions
          const osaSessions = osaTerminalProvider.listSessions();
          for (const session of osaSessions) {
            if (filter === 'all' || filter === session.terminalApp) {
              allTerminals.push({
                type: 'osa',
                id: session.sessionId,
                terminalId: session.terminalId,
                sessionId: session.sessionId,
                windowId: session.windowId,
                terminalApp: session.terminalApp || 'terminal',
                appName: session.title?.split(' - ')[0] || 'External Terminal',
                bundleId: getTerminalBundleId(session.terminalApp),
                title: session.title || '(attached session)',
                isActive: true,
              });
            }
          }

          // Get open terminal windows (not yet attached)
          const openWindows = await osaTerminalProvider.listOpenTerminals();
          const attachedWindowIds = new Set(osaSessions.map(s => s.windowId));

          for (const window of openWindows) {
            // Skip if already attached
            if (attachedWindowIds.has(window.windowId)) continue;

            if (filter === 'all' || filter === window.terminalApp) {
              allTerminals.push({
                type: 'window',
                id: window.windowId,
                windowId: window.windowId,
                windowNumber: window.windowNumber,
                terminalApp: window.terminalApp,
                appName: window.appName,
                bundleId: window.bundleId,
                title: window.title || '(untitled)',
                isActive: true,
                isFrontmost: window.isFrontmost,
                bounds: window.bounds,
              });
            }
          }
        } catch (err) {
          console.warn('⚠️ [DesktopListTerminals] Could not get OSA terminals:', err);
        }
      } else if (process.platform === 'darwin' && !canListExternalTerminals) {
        console.warn(
          '⚠️ [DesktopListTerminals] Skipping external terminal enumeration because No Sandbox profile is not active.'
        );
      }

      if (allTerminals.length === 0) {
        const appFilter = filter !== 'all' ? ` for ${filter}` : '';
        const notice =
          warnings.length > 0
            ? `\n\n${warnings.map(warning => `- ${warning}`).join('\n')}`
            : '';
        return this.formatSuccessResult(
          `No terminal sessions found${appFilter}.\n\nTo open a new terminal:\n- Use p1_terminal_open to create a PTY session\n- Use p1_desktop_open with bundleId "com.apple.Terminal" to open Terminal.app${notice}`,
          { terminals: [], ptySessions: 0, osaSessions: 0, openWindows: 0 }
        );
      }

      // Get icons for each terminal app
      const iconCache = new Map<string, string | null>();
      for (const terminal of allTerminals) {
        if (!iconCache.has(terminal.bundleId)) {
          const icon = await getAppIconBase64(terminal.bundleId).catch(() => null);
          iconCache.set(terminal.bundleId, icon);
        }
      }

      // Count by type
      const ptySessions = allTerminals.filter(t => t.type === 'pty');
      const osaSessions = allTerminals.filter(t => t.type === 'osa');
      const openWindows = allTerminals.filter(t => t.type === 'window');

      // Format output
      const terminalList = allTerminals.map((t, index) => ({
        index: index + 1,
        type: t.type,
        id: t.id,
        terminalId: t.terminalId,
        sessionId: t.sessionId,
        windowId: t.windowId,
        windowNumber: t.windowNumber,
        terminalApp: t.terminalApp,
        appName: t.appName,
        bundleId: t.bundleId,
        title: t.title,
        isActive: t.isActive,
        isFrontmost: t.isFrontmost || false,
        bounds: t.bounds,
        icon: iconCache.get(t.bundleId),
      }));

      const typeLabels: Record<string, string> = {
        pty: '🖥️ PTY',
        osa: '🍎 Attached',
        window: '📺 Window',
      };

      const contentSections = [
        `### Terminal Sessions (${allTerminals.length} total)`,
        '',
        `**PTY Sessions:** ${ptySessions.length} | **Attached (OSA):** ${osaSessions.length} | **Open Windows:** ${openWindows.length}`,
        '',
        '| # | Type | App | Title | ID | Active |',
        '|---|------|-----|-------|-----|--------|',
        ...terminalList.map(
          t =>
            `| ${t.index} | ${typeLabels[t.type] || t.type} | ${t.appName} | ${t.title.substring(0, 30)}${t.title.length > 30 ? '...' : ''} | \`${t.terminalId || t.sessionId || t.windowId}\` | ${t.isActive ? '✓' : ''} |`
        ),
        '',
        '**Usage:**',
        '- PTY sessions: Use `terminal_id` with terminal tools',
        '- Attached OSA: Use `session_id` with terminal tools',
        '- Open windows: Attach first using the window ID',
      ];

      if (warnings.length > 0) {
        contentSections.push('', '**Notes:**', ...warnings.map(note => `- ${note}`));
      }

      const content = contentSections.join('\n');

      return this.formatSuccessResult(content, {
        terminals: terminalList,
        count: allTerminals.length,
        ptySessions: ptySessions.length,
        osaSessions: osaSessions.length,
        openWindows: openWindows.length,
      });
    } catch (error: any) {
      console.error(`❌ [DesktopListTerminals] Error:`, error);
      return this.formatErrorResult(
        error?.message || 'Failed to list terminals',
        { error: error?.message }
      );
    }
  }
}
