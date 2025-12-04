import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES } from '../constants';

/**
 * ListOpenApplicationsTool - enumerates currently running foreground applications.
 */
export class ListOpenApplicationsTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_list_open_applications';
  }

  get name(): string {
    return 'p1_desktop_list_open_applications';
  }

  get displayName(): string {
    return 'List Open Applications';
  }

  get description(): string {
    return 'See every app that is already open (with bundle IDs and window titles) so you can reuse an existing window before launching or creating a new application.';
  }

  get shortDescription(): string {
    return 'List running apps';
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

  async execute(
    _args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.checkMacOS();

      const running = await this.desktopService.listRunningApplications();
      const applications = running ?? [];

      if (applications.length === 0) {
        return this.formatSuccessResult(
          'No foreground applications detected. Launch an app first, then re-run this tool.',
          {
            applications: [],
            timestamp: new Date().toISOString(),
          }
        );
      }

      const frontmost = applications.find(app => app.frontmost);
      const lines = applications.map(app => {
        const marker = app.frontmost ? '⭐ ' : '';
        const bundle = app.bundleId ? ` (${app.bundleId})` : '';
        const hidden = app.hidden ? ' *(hidden)*' : '';
        return `${marker}**${app.name}**${bundle}${hidden}`;
      });

      const message = [
        '### Running Applications',
        frontmost
          ? `Frontmost app: **${frontmost.name}**${
              frontmost.bundleId ? ` (${frontmost.bundleId})` : ''
            }`
          : '',
        '',
        ...lines,
      ]
        .filter(Boolean)
        .join('\n');

      const result = this.formatSuccessResult(message, {
        applications,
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
