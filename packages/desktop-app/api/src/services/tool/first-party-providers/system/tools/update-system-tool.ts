import type { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import type { AutoUpdaterService } from '../../../../core/auto-updater-service';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

type UpdateAction = 'check' | 'download' | 'install';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

/**
 * Tool for checking, downloading, and installing system updates.
 * Allows agents to trigger the app update flow programmatically.
 */
export class UpdateSystemTool extends BaseTool {
  private cachedUpdaterService: AutoUpdaterService | null = null;

  get id(): string {
    return 'p1_system_update_system';
  }

  get name(): string {
    return 'p1_system_update_system';
  }

  get displayName(): string {
    return 'Update System';
  }

  get description(): string {
    return `Check for, download, and install system updates.

Use action="update" with updateAction:
- "check": Check if a new version is available. Returns version info if available.
- "download": Download the available update. Only works after 'check' finds an update.
- "install": Warm the downloaded update, verify it, and switch tool routing. Only works after 'download' completes.

Typical flow:
1. Call with action="update", updateAction="check" to see if updates are available
2. If update available, call with action="update", updateAction="download" to download it
3. After download completes, call with action="update", updateAction="install" to apply the verified replacement

The "install" action keeps the current runtime serving until its replacement is ready. Existing Codex tasks and tools stay with their original runtime until they finish.`;
  }

  get shortDescription(): string {
    return 'Check for, download, and install system updates';
  }

  get categories(): string[] {
    return ['System'];
  }

  private getAutoUpdaterService(): AutoUpdaterService | null {
    if (this.cachedUpdaterService) {
      return this.cachedUpdaterService;
    }

    try {
      this.cachedUpdaterService = container.resolve<AutoUpdaterService>('AutoUpdaterService');
      return this.cachedUpdaterService;
    } catch {
      // Service not available (e.g., not running in Electron context)
      return null;
    }
  }

  async execute(
    args: Record<string, unknown>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args.updateAction as UpdateAction;

    if (args.action !== 'update' || !['check', 'download', 'install'].includes(action)) {
      return this.createErrorResult(
        'Use action="update" with updateAction="check", "download" or "install".',
        { windowId: 'system' }
      );
    }

    const updaterService = this.getAutoUpdaterService();
    if (!updaterService) {
      return this.createErrorResult(
        'Auto-updater service is not available. This tool only works in the desktop app.',
        { windowId: 'system' }
      );
    }

    try {
      // Exhaustive switch ensures all actions are handled
      switch (action) {
        case 'check':
          return await this.handleCheckAction(updaterService);
        case 'download':
          return await this.handleDownloadAction(updaterService);
        case 'install':
          return await this.handleInstallAction(updaterService);
        default:
          // TypeScript will error here if any UpdateAction is not handled
          return assertNever(action);
      }
    } catch (error: any) {
      this.logExecution(`Error during ${action}`, error);
      return this.createErrorResult(
        `Failed to ${action} update: ${error.message || String(error)}`,
        { windowId: 'system' }
      );
    }
  }

  private async handleCheckAction(updaterService: AutoUpdaterService): Promise<CallToolResult> {
    this.logExecution('Checking for updates');

    // Get current status first
    const status = updaterService.getUpdateStatus();

    // If already downloaded, report that
    if (status.updateDownloaded) {
      return this.createSuccessResult(
        {
          success: true,
          action: 'update',
          updateAction: 'check',
          updateAvailable: true,
          updateDownloaded: true,
          availableVersion: status.version,
          message: `Update v${status.version} has already been downloaded and is ready to install. Call with action="update", updateAction="install" to apply it.`,
        },
        'system',
        `Update v${status.version} is downloaded and ready to install.`
      );
    }

    // If already checking, wait a bit for result
    if (status.isChecking) {
      return this.createSuccessResult(
        {
          success: true,
          action: 'update',
          updateAction: 'check',
          updateAvailable: false,
          updateDownloaded: false,
          message: 'Already checking for updates. Please try again in a moment.',
        },
        'system',
        'Already checking for updates. Please try again in a moment.'
      );
    }

    // Trigger the check
    await updaterService.checkForUpdates();

    // Wait briefly for the check to complete
    await new Promise(resolve => setTimeout(resolve, 3000));

    // Get updated status
    const newStatus = updaterService.getUpdateStatus();

    if (newStatus.version) {
      return this.createSuccessResult(
        {
          success: true,
          action: 'update',
          updateAction: 'check',
          updateAvailable: true,
          updateDownloaded: newStatus.updateDownloaded,
          availableVersion: newStatus.version,
          message: newStatus.updateDownloaded
            ? `Update v${newStatus.version} is downloaded and ready to install.`
            : `Update v${newStatus.version} is available. Call with action="update", updateAction="download" to download it.`,
        },
        'system',
        newStatus.updateDownloaded
          ? `Update v${newStatus.version} is downloaded and ready to install.`
          : `Update v${newStatus.version} is available for download.`
      );
    }

    return this.createSuccessResult(
      {
        success: true,
        action: 'update',
        updateAction: 'check',
        updateAvailable: false,
        updateDownloaded: false,
        message: 'No available update was reported by the updater.',
      },
      'system',
      'No available update was reported by the updater.'
    );
  }

  private async handleDownloadAction(updaterService: AutoUpdaterService): Promise<CallToolResult> {
    this.logExecution('Downloading update');

    const status = updaterService.getUpdateStatus();

    // If already downloaded, report that
    if (status.updateDownloaded) {
      return this.createSuccessResult(
        {
          success: true,
          action: 'update',
          updateAction: 'download',
          updateDownloaded: true,
          availableVersion: status.version,
          message: `Update v${status.version} has already been downloaded. Call with action="update", updateAction="install" to apply it.`,
        },
        'system',
        `Update v${status.version} is already downloaded and ready to install.`
      );
    }

    // Check if there's an update to download
    if (!status.version) {
      return this.createErrorResult(
        'No update available to download. Call with action="update", updateAction="check" first to check for updates.',
        { windowId: 'system' }
      );
    }

    await updaterService.downloadUpdate();
    const downloaded = updaterService.getUpdateStatus();
    if (!downloaded.updateDownloaded && !downloaded.isDownloading) {
      return this.createErrorResult('The updater did not start or complete the download.', { windowId: 'system' });
    }
    const message = downloaded.updateDownloaded
      ? `Update v${downloaded.version} is downloaded and ready to install.`
      : `Downloading update v${downloaded.version}. Check status again to see when it completes.`;
    return this.createSuccessResult(
      {
        success: true,
        action: 'update',
        updateAction: 'download',
        updateDownloaded: downloaded.updateDownloaded,
        availableVersion: downloaded.version,
        message,
      },
      'system',
      message
    );
  }

  private async handleInstallAction(updaterService: AutoUpdaterService): Promise<CallToolResult> {
    this.logExecution('Installing update');

    const status = updaterService.getUpdateStatus();

    // Check if there's a downloaded update to install
    if (!status.updateDownloaded) {
      if (status.version) {
        return this.createErrorResult(
          `Update v${status.version} is available but not yet downloaded. Call with action="update", updateAction="download" first.`,
          { windowId: 'system' }
        );
      }
      return this.createErrorResult(
        'No update downloaded to install. Call with action="update" and updateAction="check", then "download" first.',
        { windowId: 'system' }
      );
    }

    // Install the update
    this.logExecution('Starting verified runtime handoff');
    if (!updaterService.installUpdate()) {
      return this.createErrorResult('The updater refused installation. Inspect the update error before retrying.', { windowId: 'system' });
    }

    // This response remains on the original runtime while its replacement warms.
    return this.createSuccessResult(
      {
        success: true,
        action: 'update',
        updateAction: 'install',
        message:
          'Starting the verified replacement. Tools switch after readiness; existing tasks continue on their original runtime until they finish.',
      },
      'system',
      'Preparing the update while current tools and tasks keep running...'
    );
  }
}
