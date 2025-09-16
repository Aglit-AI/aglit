/**
 * GitHub Tool Provider
 * Main provider class for GitHub operations with media upload support
 */

import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { injectable } from 'tsyringe';
import { GitHubOperationsTool } from './tools/github-operations.js';
import { EnhancedPRTool } from './tools/pr-enhanced.js';

@injectable()
export class GitHubProvider implements ToolProvider {
  name = 'GitHub';
  requiresAuth = false; // Uses gh CLI authentication

  private githubOperationsTool: GitHubOperationsTool;
  private enhancedPRTool: EnhancedPRTool;

  constructor() {
    // Initialize tool instances
    this.githubOperationsTool = new GitHubOperationsTool();
    this.enhancedPRTool = new EnhancedPRTool();

    console.log('🐙 [GITHUB-PROVIDER] Initialized with GitHub CLI operations and media support');
  }

  getTools(): Tool[] {
    return [
      this.githubOperationsTool.getToolDefinition(),
      this.enhancedPRTool.getToolDefinition()
    ];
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
        case 'github_operations':
          return await this.githubOperationsTool.execute(args, context);

        case 'github_create_pr_with_media':
          return await this.enhancedPRTool.execute(args, context);

        default:
          throw new Error(`Unknown GitHub tool: ${toolName}`);
      }
    } catch (error: any) {
      console.error(`❌ [GITHUB-PROVIDER] Tool execution failed: ${toolName}`, error);

      return {
        content: [{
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
1. Install GitHub CLI: \`brew install gh\` or visit https://cli.github.com
2. Authenticate: \`gh auth login\`
3. Check current directory is a Git repository
4. Verify file paths exist and are accessible

If the issue persists, try running the operation manually with \`gh\` command.`
        }],
        isError: true,
        _meta: {
          toolName,
          provider: 'GitHub',
          error: error.message
        }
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
        operation: 'check_auth'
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
          'Reviewer Requests'
        ],
        error: statusResult.isError ? 'GitHub CLI not properly configured' : undefined
      };
    } catch (error) {
      return {
        available: false,
        authenticated: false,
        capabilities: [],
        error: error instanceof Error ? error.message : String(error)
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
      uploadServices: ['file.io', '0x0.st', 'transfer.sh']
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
}