import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DesktopService } from '../../../../core/desktop-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';

interface InstalledApplication {
  name: string;
  bundleId?: string;
  version?: string;
  path: string;
  source: 'system' | 'system-extra' | 'user';
}

/**
 * ListApplicationsTool - enumerates installed macOS applications from standard locations.
 */
export class ListApplicationsTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_list_applications';
  }

  get name(): string {
    return 'p1_desktop_list_applications';
  }

  get description(): string {
    return 'List installed macOS applications found under /Applications, /System/Applications, and ~/Applications. Each entry includes path, version, and bundle ID when available.';
  }

  get shortDescription(): string {
    return 'List installed macOS apps';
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

  async execute(args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();
      const normalizedReason = extractReasonFromArgs(args);
      const installedApps = await this.getInstalledApplications();
      installedApps.sort((a, b) => a.name.localeCompare(b.name));

      const timestamp = new Date().toISOString();
      const payload = {
        totalCount: installedApps.length,
        timestamp,
        reason: normalizedReason ?? undefined,
        applications: installedApps.map(app => ({
          name: app.name,
          bundleId: app.bundleId ?? null,
          version: app.version ?? null,
          path: app.path,
          source: app.source,
        })),
      };

      const metadata: Record<string, unknown> = {
        streamKind: 'desktop',
        desktopStreamMode: 'desktop',
        displayId: 1, // Primary display for desktop stream
        desktopStreamLabel: 'Desktop',
        ...(normalizedReason ? { reason: normalizedReason } : {}),
      };

      const message = `Discovered ${payload.totalCount} installed application${payload.totalCount === 1 ? '' : 's'}.`;
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: message,
          },
        ],
        isError: false,
        metadata,
        _meta: {
          data: payload,
        },
      };

      return result;
    } catch (error: any) {
      console.error('❌ [ListApplications] Error:', error);
      return this.formatErrorResult(error.message || 'Failed to list applications');
    }
  }

  private async getInstalledApplications(): Promise<InstalledApplication[]> {
    const candidates: Array<{ directory: string; source: InstalledApplication['source'] }> = [
      { directory: '/Applications', source: 'system' },
      { directory: '/System/Applications', source: 'system-extra' },
      { directory: path.join(os.homedir(), 'Applications'), source: 'user' },
    ];

    const discovered = new Map<string, InstalledApplication>();

    for (const { directory, source } of candidates) {
      const apps = await this.collectApplicationsFromDirectory(directory, source);
      for (const app of apps) {
        const key = app.bundleId ?? app.path;
        if (!discovered.has(key)) {
          discovered.set(key, app);
        }
      }
    }

    return Array.from(discovered.values());
  }

  private async collectApplicationsFromDirectory(
    directory: string,
    source: InstalledApplication['source']
  ): Promise<InstalledApplication[]> {
    try {
      const stat = await fsPromises.stat(directory);
      if (!stat.isDirectory()) {
        return [];
      }
    } catch {
      return [];
    }

    const dirents = await fsPromises.readdir(directory, { withFileTypes: true });
    const results: InstalledApplication[] = [];

    for (const dirent of dirents) {
      if (!dirent.name.endsWith('.app')) {
        continue;
      }

      const appPath = path.join(directory, dirent.name);
      let bundleId: string | undefined;
      let version: string | undefined;
      let displayName: string | undefined;

      const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');

      if (fs.existsSync(infoPlistPath)) {
        const info = this.readInfoPlist(infoPlistPath);
        bundleId = info.bundleId ?? bundleId;
        displayName = info.displayName ?? displayName;
        version = info.version ?? version;
      }

      const name =
        displayName ?? dirent.name.replace(/\.app$/i, '') ?? path.basename(appPath, '.app');

      results.push({
        name,
        bundleId,
        version,
        path: appPath,
        source,
      });
    }

    return results;
  }

  private readInfoPlist(infoPlistPath: string): {
    bundleId?: string;
    displayName?: string;
    version?: string;
  } {
    try {
      const raw = fs.readFileSync(infoPlistPath, 'utf8');
      const bundleIdMatch =
        raw.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/) ||
        raw.match(/\"CFBundleIdentifier\"\s*=\s*\"([^\";]+)\"/);
      const displayNameMatch =
        raw.match(/<key>CFBundleDisplayName<\/key>\s*<string>([^<]+)<\/string>/) ||
        raw.match(/<key>CFBundleName<\/key>\s*<string>([^<]+)<\/string>/) ||
        raw.match(/\"CFBundleDisplayName\"\s*=\s*\"([^\";]+)\"/) ||
        raw.match(/\"CFBundleName\"\s*=\s*\"([^\";]+)\"/);
      const versionMatch =
        raw.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/) ||
        raw.match(/<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/) ||
        raw.match(/\"CFBundleShortVersionString\"\s*=\s*\"([^\";]+)\"/) ||
        raw.match(/\"CFBundleVersion\"\s*=\s*\"([^\";]+)\"/);

      return {
        bundleId: bundleIdMatch?.[1],
        displayName: displayNameMatch?.[1],
        version: versionMatch?.[1],
      };
    } catch (error) {
      console.warn(
        `⚠️  [ListApplications] Failed to inspect Info.plist at ${infoPlistPath}:`,
        (error as Error)?.message ?? error
      );
      return {};
    }
  }
}
