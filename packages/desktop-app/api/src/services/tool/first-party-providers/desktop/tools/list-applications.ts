import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES } from '../constants';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

interface RunningApplication {
  name: string;
  bundleId?: string;
  frontmost: boolean;
}

/**
 * ListApplicationsTool - enumerates foreground macOS applications
 */
export class ListApplicationsTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_list_applications';
  }

  get name(): string {
    return '1p_desktop_list_applications';
  }

  get description(): string {
    return 'List all currently running foreground macOS applications along with their bundle IDs and indicate which app is frontmost. Useful before building desktop automations so you can target the correct app.';
  }

  get shortDescription(): string {
    return 'List running macOS apps';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Automation'];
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
      properties: {},
    };
  }

  async execute(_args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();

      const foregroundApps = await this.getRunningApplications();
      if (foregroundApps.length === 0) {
        return this.formatSuccessResult(
          'No foreground applications detected. Launch an app first, then re-run this tool.',
          {
            applications: [],
            timestamp: new Date().toISOString(),
          }
        );
      }

      const frontmost = foregroundApps.find(app => app.frontmost);
      const lines = foregroundApps.map(app => {
        const marker = app.frontmost ? '⭐ ' : '';
        const bundle = app.bundleId ? ` (${app.bundleId})` : '';
        return `${marker}**${app.name}**${bundle}`;
      });

      const message = [
        '### Running Applications',
        frontmost ? `Frontmost app: **${frontmost.name}**${frontmost.bundleId ? ` (${frontmost.bundleId})` : ''}` : '',
        '',
        ...lines,
        '',
        '💡 *App Builder Tip*: After finding the right app, use `1p_desktop_open_application` to focus it before taking actions or capturing a screenshot.',
      ]
        .filter(Boolean)
        .join('\n');

      return this.formatSuccessResult(message, {
        applications: foregroundApps,
        timestamp: new Date().toISOString(),
      });
    } catch (error: any) {
      console.error('❌ [ListApplications] Error:', error);
      return this.formatErrorResult(error.message || 'Failed to list applications');
    }
  }

  private async getRunningApplications(): Promise<RunningApplication[]> {
    const automationApps = await this.desktopService.listRunningApplications();
    if (automationApps && automationApps.length > 0) {
      return automationApps.map(app => ({
        name: app.name,
        bundleId: app.bundleId,
        frontmost: app.frontmost,
      }));
    }

    const script = `
      set output to ""
      tell application "System Events"
        set frontApp to name of first process whose frontmost is true
        set visibleProcesses to every process whose background only is false
        repeat with proc in visibleProcesses
          set procName to name of proc
          try
            set procBundleId to bundle identifier of proc
          on error
            set procBundleId to ""
          end try
          set isFrontmost to (procName = frontApp)
          set output to output & procName & "|||"<<procBundleId & "|||"<<isFrontmost & "\\n"
        end repeat
      end tell
      return output
    `.replace(/\s+/g, ' ');

    const { stdout } = await execAsync(`osascript -e '${script.replace(/'/g, "'\\''")}'`);
    const lines = stdout
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);

    const apps: RunningApplication[] = [];
    for (const line of lines) {
      const [name = '', bundleId = '', frontmost = 'false'] = line.split('|||');
      if (!name) continue;
      apps.push({
        name,
        bundleId: bundleId || undefined,
        frontmost: frontmost === 'true',
      });
    }

    // Deduplicate by name
    const seen = new Map<string, RunningApplication>();
    for (const app of apps) {
      if (!seen.has(app.name)) {
        seen.set(app.name, app);
      } else if (app.frontmost) {
        seen.set(app.name, app);
      }
    }

    return Array.from(seen.values()).sort((a, b) => {
      if (a.frontmost && !b.frontmost) return -1;
      if (!a.frontmost && b.frontmost) return 1;
      return a.name.localeCompare(b.name);
    });
  }
}
