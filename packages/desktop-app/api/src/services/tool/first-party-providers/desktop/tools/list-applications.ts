import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES } from '../constants';

const execFileAsync = promisify(execFile);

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
    return '1p_desktop_list_applications';
  }

  get name(): string {
    return '1p_desktop_list_applications';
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

  async execute(
    _args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.checkMacOS();

      const installedApps = await this.getInstalledApplications();
      if (installedApps.length === 0) {
        const metadata: Record<string, unknown> = {
          streamKind: 'desktop',
          desktopStreamMode: 'desktop',
          displayId: 1, // Primary display for desktop stream
          desktopStreamLabel: 'Desktop Screen',
        };

        return this.formatSuccessResult(
          [
            'No applications were found in the default installation folders.',
            'Schedule a manual review of your installation directories or confirm the tool has the right permissions.',
          ].join('\n\n'),
          {
            applications: [],
            timestamp: new Date().toISOString(),
          },
          metadata
        );
      }

      installedApps.sort((a, b) => a.name.localeCompare(b.name));

      const summaryLines = installedApps.slice(0, 40).map(app => {
        const bundle = app.bundleId ? ` (${app.bundleId})` : '';
        const version = app.version ? ` – v${app.version}` : '';
        const sourceTag =
          app.source === 'user' ? ' (user)' : app.source === 'system-extra' ? ' (system)' : '';
        return `• **${app.name}**${bundle}${version}${sourceTag}\n  \`${app.path}\``;
      });

      const trimmedMessage =
        installedApps.length > summaryLines.length
          ? summaryLines.concat([
              `…and ${installedApps.length - summaryLines.length} more applications.`,
            ])
          : summaryLines;

      const message = [
        '### Installed Applications',
        `Total detected: **${installedApps.length}**`,
        '',
        ...trimmedMessage,
        '',
        'Tip: use `1p_app_open` with a bundle ID to launch or focus one of these apps.',
      ].join('\n');

      const metadata: Record<string, unknown> = {
        streamKind: 'desktop',
        desktopStreamMode: 'desktop',
        displayId: 1, // Primary display for desktop stream
        desktopStreamLabel: 'Desktop Screen',
      };

      return this.formatSuccessResult(
        message,
        {
          applications: installedApps,
          timestamp: new Date().toISOString(),
        },
        metadata
      );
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
