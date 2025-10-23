import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseMobileTool } from '../base-mobile-tool';
import { DesktopService } from '../../desktop/desktop-service';
import { MobileService } from '../mobile-service';

export class ViewMobileLogsTool extends BaseMobileTool {
  constructor(desktopService: DesktopService, mobileService: MobileService) {
    super(desktopService, mobileService);
  }

  get id(): string {
    return '1p_mobile_view_logs';
  }

  get name(): string {
    return '1p_mobile_view_logs';
  }

  get description(): string {
    return 'Fetch recent device logs from the active simulator or emulator. Supports filtering by process or NSPredicate.';
  }

  get shortDescription(): string {
    return 'View mobile logs';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        platform: {
          type: 'string',
          enum: ['ios', 'android'],
          description: 'Platform to query (default: ios).',
          default: 'ios',
        },
        udidOrSerial: {
          type: 'string',
          description: 'Optional simulator UDID or Android serial if multiple devices are attached.',
        },
        lastSeconds: {
          type: 'number',
          description: 'Time window to fetch logs for (iOS only). Defaults to 120 seconds.',
        },
        predicate: {
          type: 'string',
          description: 'iOS-only NSPredicate to filter log entries.',
        },
        process: {
          type: 'string',
          description: 'Process/package name to focus on.',
        },
        limit: {
          type: 'number',
          description: 'Max number of log lines to include in the response.',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const platform = this.resolvePlatform(args.platform);
      const logs = await this.mobileService.fetchLogs({
        platform,
        udidOrSerial:
          typeof args.udidOrSerial === 'string' && args.udidOrSerial.trim().length > 0
            ? args.udidOrSerial.trim()
            : undefined,
        lastSeconds:
          typeof args.lastSeconds === 'number' && args.lastSeconds > 0 ? args.lastSeconds : undefined,
        predicate:
          typeof args.predicate === 'string' && args.predicate.trim().length > 0
            ? args.predicate.trim()
            : undefined,
        process:
          typeof args.process === 'string' && args.process.trim().length > 0
            ? args.process.trim()
            : undefined,
        limit: typeof args.limit === 'number' && args.limit > 0 ? args.limit : undefined,
      });

      const bundleId = this.resolveBundleId(platform);
      const lines = logs.split('\n');
      const truncated = typeof args.limit === 'number' && lines.length > args.limit;

      const summary = [
        `🧾 Retrieved ${lines.length} log line${lines.length === 1 ? '' : 's'} from ${platform === 'ios' ? 'iOS Simulator' : 'Android Emulator'}.`,
        truncated ? `Showing last ${args.limit} entries.` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return {
        content: [
          {
            type: 'text',
            text: summary,
            mimeType: 'text/markdown',
          },
          {
            type: 'text',
            text: logs || '(no log output)',
            mimeType: 'text/plain',
          },
        ],
        isError: false,
        _meta: {
          desktopAppleBundleId: bundleId,
          platform,
          lineCount: lines.length,
          truncated,
        },
      };
    } catch (error: any) {
      return this.formatErrorResult(error?.message || String(error), {
        platform: args?.platform ?? 'ios',
      });
    }
  }
}
