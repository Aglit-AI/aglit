import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { listRunningApplications as listWindowRunningApplications } from '../../../../core/window';
import { DESKTOP_CATEGORIES } from '../constants';

/**
 * ListOpenApplicationsTool - enumerates currently running foreground applications.
 */
export class ListOpenApplicationsTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'desktop_list_open_applications_internal';
  }

  get name(): string {
    return 'desktop_list_open_applications_internal';
  }

  get displayName(): string {
    return 'Apps';
  }

  get description(): string {
    return 'List running apps with bundle IDs and window titles.';
  }

  get shortDescription(): string {
    return 'Get open apps';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Automation'];
  }

  get providerId(): string {
    return 'desktop';
  }

  async execute(
    _args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.desktopService.checkPlatformSupported();

      const windowApplications = await listWindowRunningApplications();
      const running =
        windowApplications.length > 0
          ? windowApplications
          : ((await this.desktopService.listRunningApplications()) ?? []);
      const applications = running.map(app => {
        const source = app as { hidden?: boolean; icon?: unknown; windows?: unknown };
        return {
          ...app,
          appId: app.appId || app.name,
          hidden: source.hidden,
          windows: Array.isArray(source.windows) ? source.windows : [],
          icon: typeof source.icon === 'string' ? source.icon : null,
        };
      });
      const apps = applications;

      if (applications.length === 0) {
        return this.formatSuccessResult(
          'No foreground applications detected. Launch an app first, then re-run this tool.',
          {
            applications: [],
            apps: [],
            timestamp: new Date().toISOString(),
          }
        );
      }

      const frontmost = applications.find(app => app.frontmost);
      const lines = applications.map(app => {
        const marker = app.frontmost ? '⭐ ' : '';
        const bundle = app.appId ? ` (${app.appId})` : '';
        const hidden = app.hidden ? ' *(hidden)*' : '';
        return `${marker}**${app.name}**${bundle}${hidden}`;
      });

      const message = [
        '### Open Apps',
        frontmost
          ? `Frontmost app: **${frontmost.name}**${frontmost.appId ? ` (${frontmost.appId})` : ''}`
          : '',
        '',
        ...lines,
      ]
        .filter(Boolean)
        .join('\n');

      const result = this.formatSuccessResult(message, {
        applications,
        apps,
        timestamp: new Date().toISOString(),
      });

      if (result._meta) {
        (result._meta as Record<string, unknown>).toolReason =
          `Listed ${applications.length} applications`;
      }

      return result;
    } catch (error: any) {
      console.error('❌ [ListOpenApplications] Error:', error);
      return this.formatErrorResult(error.message || 'Failed to list running applications');
    }
  }
}
