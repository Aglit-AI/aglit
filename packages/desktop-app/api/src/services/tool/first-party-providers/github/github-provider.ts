/**
 * GitHub Tool Provider
 * Main provider class for GitHub operations with media upload support
 */

import {
  CallToolResult,
  CLISetupConfig,
  SetupContext,
  SetupResult,
  SetupStatus,
} from '@aglit-ai/types';
import { singleton } from 'tsyringe';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { GitHubOperationsTool } from './tools/github-operations';
import { EnhancedPRTool } from './tools/pr-enhanced';
import { GitHubCLIWrapper } from './utils/gh-cli-wrapper';

@singleton()
export class GitHubProvider {
  name = 'github';
  requiresAuth = false; // Uses gh CLI authentication

  private githubOperationsTool: GitHubOperationsTool;
  private enhancedPRTool: EnhancedPRTool;

  constructor() {
    // Initialize tool instances
    this.githubOperationsTool = new GitHubOperationsTool();
    this.enhancedPRTool = new EnhancedPRTool();

    console.log('🐙 [GITHUB-PROVIDER] Initialized with GitHub CLI operations and media support');
  }

  getTools(): ProviderTool[] {
    return [
      this.githubOperationsTool.getToolDefinition(),
      this.enhancedPRTool.getToolDefinition(),
    ].map(tool => {
      const categories =
        Array.isArray((tool as any).categories) && (tool as any).categories.length > 0
          ? (tool as any).categories
          : (tool as any).category
            ? [(tool as any).category]
            : ['GitHub'];

      const { category, ...rest } = tool as any;

      const { providerType, providerName } = deriveProviderMetadata(rest.id);

      return {
        ...rest,
        name: rest.id,
        displayName: rest.name,
        categories,
        shortDescription:
          tool.description.length > 100
            ? tool.description.substring(0, 97) + '...'
            : tool.description,
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
      } as ProviderTool;
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log(`🐙 [GITHUB-PROVIDER] Executing tool: ${toolName}`);

      switch (toolName) {
        case '1p_github_github_operations':
          return await this.githubOperationsTool.execute(args, context);

        case '1p_github_github_create_pr_with_media':
          return await this.enhancedPRTool.execute(args, context);

        default:
          throw new Error(`Unknown GitHub tool: ${toolName}`);
      }
    } catch (error: any) {
      console.error(`❌ [GITHUB-PROVIDER] Tool execution failed: ${toolName}`, error);

      return {
        content: [
          {
            type: 'text',
            text: `**GitHub Tool Error**

**Tool:** ${toolName}
**Error:** ${error.message}

**Common Issues:**
- GitHub CLI not installed or authenticated
- Invalid file paths for media uploads
- Missing required parameters
- Network connectivity issues
- Repository permissions

**Quick Fixes:**
    1. Install GitHub CLI: download from https://cli.github.com or use your platform package manager (winget, apt, etc.)
2. Authenticate: \`gh auth login\`
3. Check current directory is a Git repository
4. Verify file paths exist and are accessible

If the issue persists, try running the operation manually with \`gh\` command.`,
          },
        ],
        isError: true,
        _meta: {
          toolName,
          provider: 'GitHub',
          error: error.message,
        },
      };
    }
  }

  /**
   * Get provider status and capabilities
   */
  async getStatus(): Promise<{
    available: boolean;
    authenticated: boolean;
    capabilities: string[];
    error?: string;
  }> {
    try {
      // Use the GitHub operations tool to check status
      const statusResult = await this.githubOperationsTool.execute({
        operation: 'check_auth',
      });

      const available = (statusResult._meta as any)?.available || false;
      const authenticated = (statusResult._meta as any)?.authenticated || false;

      return {
        available,
        authenticated,
        capabilities: [
          'Pull Request Creation',
          'Issue Management',
          'Image Compression & Upload',
          'Video Compression & Upload',
          'Automatic Media Embedding',
          'Draft PR Support',
          'Label & Assignee Management',
          'Reviewer Requests',
        ],
        error: statusResult.isError ? 'GitHub CLI not properly configured' : undefined,
      };
    } catch (error) {
      return {
        available: false,
        authenticated: false,
        capabilities: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Get supported media formats
   */
  getSupportedMediaFormats(): {
    images: string[];
    videos: string[];
    uploadServices: string[];
  } {
    return {
      images: ['png', 'jpg', 'jpeg', 'gif', 'webp'],
      videos: ['mp4', 'mov', 'avi', 'mkv'],
      uploadServices: ['file.io', '0x0.st', 'transfer.sh'],
    };
  }

  /**
   * Clean up any resources (mainly temporary files)
   */
  public async cleanup(): Promise<void> {
    console.log('🧹 [GITHUB-PROVIDER] Cleaning up resources');

    // The compression tool handles its own cleanup automatically
    // No additional cleanup needed for this provider
  }

  // Setup system implementation
  getSetupConfig(): CLISetupConfig {
    return {
      type: 'cli',
      name: 'GitHub CLI',
      description:
        'GitHub CLI authentication for repository operations and pull request management',
      guide: `I'll help you set up GitHub CLI authentication for repository operations. This enables:

**What you'll get access to:**
- Create and manage pull requests with automatic media compression
- Manage issues, labels, and reviewers
- Upload images and videos (automatically compressed and hosted)
- Full repository access for collaboration workflows
- Integration with GitHub's web interface

**Prerequisites included in setup:**
- A GitHub account (personal or organization)
- Internet connection for CLI download and authentication
- Admin privileges to install software on your system

**The setup process:**
1. Install GitHub CLI for your operating system
2. Run the authentication command (opens your browser)
3. Log in to GitHub and authorize the CLI
4. Verify the connection works correctly

I can detect your operating system and provide specific installation commands. I'll also help troubleshoot common issues like firewall problems, authentication failures, or permission issues.

**Automatic features:**
- Media files are automatically compressed (images <1MB, videos <10MB)
- Multiple hosting services as backup (file.io, 0x0.st, transfer.sh)
- Direct embedding in pull request descriptions
- Maintains original quality while meeting GitHub's size limits`,
      cliName: 'gh',
      installCommands: {
        macos: ['open https://cli.github.com', '# Download and run the macOS installer (PKG)'],
        windows: [
          'winget install GitHub.cli',
          '# Alternative: Download from https://github.com/cli/cli/releases',
        ],
        linux: [
          'sudo apt update',
          'sudo apt install gh',
          '# For other distros: https://github.com/cli/cli/blob/trunk/docs/install_linux.md',
        ],
      },
      authCommands: [
        'gh auth login --web',
        '# Follow the browser prompts to complete authentication',
      ],
      verificationCommand: 'gh auth status',
      environmentVariables: {
        GH_TOKEN: 'Optional: Personal access token for advanced operations',
        GITHUB_CLI_NAME: 'Optional: Custom CLI executable name (default: gh)',
      },
      troubleshootingSteps: [
        'Verify GitHub CLI is installed: gh --version',
        'Check if already authenticated: gh auth status',
        'Try logging out and back in: gh auth logout && gh auth login',
        'For corporate networks: check proxy settings with IT',
        'Verify GitHub is accessible: ping github.com',
        'Check firewall allows HTTPS traffic on port 443',
        'Try authentication in incognito/private browser window',
        'For 2FA issues: ensure authenticator app is working correctly',
      ],
    };
  }

  async checkSetupStatus(context?: SetupContext): Promise<SetupStatus> {
    try {
      const cliWrapper = new GitHubCLIWrapper();

      // Check if GitHub CLI is available
      const isAvailable = await cliWrapper.checkAvailability();

      if (!isAvailable) {
        return {
          isConfigured: false,
          isAuthenticated: false,
          lastChecked: new Date(),
          errors: ['GitHub CLI is not installed or not accessible in PATH'],
        };
      }

      // Check authentication status
      const availability = await cliWrapper.checkAvailability();

      // Get version info
      let version = 'Unknown';
      try {
        const versionResult = await cliWrapper.executeCommand(['--version']);
        if (versionResult.success) {
          version = versionResult.stdout.trim();
        }
      } catch (error) {
        console.warn('Failed to get GitHub CLI version:', error);
      }

      return {
        isConfigured: availability.available,
        isAuthenticated: availability.authenticated,
        lastChecked: new Date(),
        version,
        capabilities: [
          'Pull Request Creation',
          'Issue Management',
          'Repository Access',
          'Media Upload & Compression',
          'Automatic Image Optimization',
          'Video Compression',
          'Multi-service File Hosting',
          'Draft PR Support',
          'Label & Assignee Management',
          'Reviewer Requests',
        ],
        connectionInfo: availability.authenticated
          ? {
              account: 'Connected',
              scopes: [],
            }
          : {},
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown setup check error'],
      };
    }
  }

  async initiateSetup(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        // Get OS-specific install commands
        const os = context?.operatingSystem || this.detectOperatingSystem();
        const setupConfig = this.getSetupConfig();
        const installCommands =
          setupConfig.installCommands[os] || setupConfig.installCommands.macos;

        return {
          success: false,
          message: 'GitHub CLI not installed',
          errors: ['GitHub CLI is not installed or not accessible'],
          nextSteps: [
            `Install GitHub CLI for ${os}:`,
            ...(installCommands || []),
            'Restart your terminal/command prompt',
            'Run setup again to continue with authentication',
          ],
          status,
        };
      }

      if (!status.isAuthenticated) {
        return {
          success: true,
          message: 'GitHub CLI is installed. Ready for authentication.',
          nextSteps: [
            'Run: gh auth login --web',
            'Follow the browser prompts to authenticate',
            'Grant the requested permissions',
            'Return here to verify the connection',
          ],
          status,
        };
      }

      return {
        success: true,
        message: 'GitHub CLI is already set up and authenticated!',
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to initiate GitHub setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async completeSetup(params: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      // Verify the setup is working
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        return {
          success: false,
          message: 'GitHub CLI is still not installed',
          errors: ['Please install GitHub CLI first'],
          status,
        };
      }

      if (!status.isAuthenticated) {
        return {
          success: false,
          message: 'GitHub CLI authentication not completed',
          errors: ['Please run: gh auth login --web'],
          nextSteps: [
            'Run: gh auth login --web',
            'Complete the authentication in your browser',
            'Try setup completion again',
          ],
          status,
        };
      }

      // Test the connection with a simple operation
      try {
        const cliWrapper = new GitHubCLIWrapper();
        const testResult = await cliWrapper.executeCommand(['repo', 'list', '--limit', '1']);

        if (!testResult.success) {
          return {
            success: false,
            message: 'GitHub CLI authentication test failed',
            errors: [`Test failed: ${testResult.stderr || 'Command failed'}`],
            status,
          };
        }
      } catch (error) {
        return {
          success: false,
          message: 'Failed to test GitHub CLI connection',
          errors: [error instanceof Error ? error.message : 'Unknown test error'],
          status,
        };
      }

      return {
        success: true,
        message:
          'GitHub CLI setup completed successfully! You can now create pull requests, manage issues, and upload media files.',
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
      return {
        success: false,
        message: `Failed to complete GitHub setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      const cliWrapper = new GitHubCLIWrapper();

      // Attempt to log out of GitHub CLI
      try {
        await cliWrapper.executeCommand(['auth', 'logout']);
      } catch (error) {
        console.warn('Failed to logout from GitHub CLI:', error);
        // Continue with reset even if logout fails
      }

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message: 'GitHub CLI authentication has been reset. You will need to re-authenticate.',
        nextSteps: [
          'Run: gh auth login --web',
          'Complete authentication in your browser',
          'Verify connection works correctly',
        ],
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset GitHub setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  private detectOperatingSystem(): 'macos' | 'windows' | 'linux' {
    const platform = process.platform;
    switch (platform) {
      case 'darwin':
        return 'macos';
      case 'win32':
        return 'windows';
      default:
        return 'linux';
    }
  }
}
