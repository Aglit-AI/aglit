import type { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import type { AutoUpdaterService } from '../../../../core/auto-updater-service';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

type UpdateAction = 'check' | 'download' | 'install';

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

Actions:
- "check": Check if a new version is available. Returns version info if available.
- "download": Download the available update. Only works after 'check' finds an update.
- "install": Install the downloaded update and restart the application. Only works after 'download' completes.

Typical flow:
1. Call with action="check" to see if updates are available
2. If update available, call with action="download" to download it
3. After download completes, call with action="install" to install and restart

Note: The "install" action will restart the application, so ensure all work is saved before calling it.`;
  }

  get shortDescription(): string {
    return 'Check for, download, and install system updates';
  }

  get categories(): string[] {
    return ['System'];
  }

  get autoExecute(): boolean {
    // Check is safe to auto-execute, but download/install should require confirmation
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['check', 'download', 'install'],
          description:
            'The update action to perform: "check" to check for updates, "download" to download available update, "install" to install and restart.',
        },
      },
      required: ['action'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the action succeeded',
        },
        action: {
          type: 'string',
          description: 'The action that was performed',
        },
        updateAvailable: {
          type: 'boolean',
          description: 'Whether an update is available (for check action)',
        },
        currentVersion: {
          type: 'string',
          description: 'Current app version',
        },
        availableVersion: {
          type: 'string',
          description: 'Available update version (if any)',
        },
        updateDownloaded: {
          type: 'boolean',
          description: 'Whether an update has been downloaded and is ready to install',
        },
        message: {
          type: 'string',
          description: 'Human-readable status message',
        },
      },
      required: ['success', 'action', 'message'],
    };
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
    const action = args.action as UpdateAction;

    if (!action || !['check', 'download', 'install'].includes(action)) {
      return this.createErrorResult(
        'Invalid action. Must be one of: "check", "download", "install"',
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
      switch (action) {
        case 'check':
          return await this.handleCheckAction(updaterService);
        case 'download':
          return await this.handleDownloadAction(updaterService);
        case 'install':
          return await this.handleInstallAction(updaterService);
        default:
          return this.createErrorResult(`Unknown action: ${action}`, { windowId: 'system' });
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
          action: 'check',
          updateAvailable: true,
          updateDownloaded: true,
          availableVersion: status.version,
          message: `Update v${status.version} has already been downloaded and is ready to install. Call with action="install" to apply it.`,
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
          action: 'check',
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
          action: 'check',
          updateAvailable: true,
          updateDownloaded: newStatus.updateDownloaded,
          availableVersion: newStatus.version,
          message: newStatus.updateDownloaded
            ? `Update v${newStatus.version} is downloaded and ready to install.`
            : `Update v${newStatus.version} is available. Call with action="download" to download it.`,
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
        action: 'check',
        updateAvailable: false,
        updateDownloaded: false,
        message: 'You are running the latest version.',
      },
      'system',
      'You are running the latest version.'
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
          action: 'download',
          updateDownloaded: true,
          availableVersion: status.version,
          message: `Update v${status.version} has already been downloaded. Call with action="install" to apply it.`,
        },
        'system',
        `Update v${status.version} is already downloaded and ready to install.`
      );
    }

    // Check if there's an update to download
    if (!status.version) {
      return this.createErrorResult(
        'No update available to download. Call with action="check" first to check for updates.',
        { windowId: 'system' }
      );
    }

    // Start the download
    await updaterService.downloadUpdate();

    return this.createSuccessResult(
      {
        success: true,
        action: 'download',
        updateDownloaded: false, // Will be true once download completes
        availableVersion: status.version,
        message: `Started downloading update v${status.version}. The download is running in the background. Check status again to see when it completes.`,
      },
      'system',
      `Started downloading update v${status.version}. The download is running in the background.`
    );
  }

  private async handleInstallAction(updaterService: AutoUpdaterService): Promise<CallToolResult> {
    this.logExecution('Installing update');

    const status = updaterService.getUpdateStatus();

    // Check if there's a downloaded update to install
    if (!status.updateDownloaded) {
      if (status.version) {
        return this.createErrorResult(
          `Update v${status.version} is available but not yet downloaded. Call with action="download" first.`,
          { windowId: 'system' }
        );
      }
      return this.createErrorResult(
        'No update downloaded to install. Call with action="check" and action="download" first.',
        { windowId: 'system' }
      );
    }

    // Install the update
    this.logExecution('Triggering install and restart');
    updaterService.installUpdate();

    // Note: The app will restart, so this response may not be seen
    return this.createSuccessResult(
      {
        success: true,
        action: 'install',
        message:
          'Installing update and restarting the application. The app will restart momentarily.',
      },
      'system',
      'Installing update and restarting the application...'
    );
  }
}
