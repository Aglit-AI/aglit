"use strict";
/**
 * GitHub Operations Tool
 * Core GitHub CLI wrapper tool with media support
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GitHubOperationsTool = void 0;
const gh_cli_wrapper_1 = require("../utils/gh-cli-wrapper");
const compression_1 = require("../utils/compression");
const github_asset_manager_1 = require("../utils/github-asset-manager");
const path_1 = __importDefault(require("path"));
class GitHubOperationsTool {
    constructor() {
        this.ghCli = new gh_cli_wrapper_1.GitHubCLIWrapper();
        this.compressor = new compression_1.MediaCompressor();
        this.assetManager = new github_asset_manager_1.GitHubAssetManager();
    }
    getToolDefinition() {
        return {
            id: 'github_operations',
            name: 'GitHub Operations',
            description: 'Execute GitHub CLI operations including PR/issue creation with automatic media compression and GitHub release asset upload',
            category: 'github',
            providerId: 'GitHub',
            inputSchema: {
                type: 'object',
                properties: {
                    operation: {
                        type: 'string',
                        enum: ['create_pr', 'edit_pr', 'create_issue', 'edit_issue', 'list_prs', 'repo_info', 'check_auth'],
                        description: 'The GitHub operation to perform'
                    },
                    title: {
                        type: 'string',
                        description: 'Title for PR or issue (required for create operations)'
                    },
                    body: {
                        type: 'string',
                        description: 'Body/description for PR or issue'
                    },
                    base: {
                        type: 'string',
                        description: 'Base branch for PR (defaults to default branch)'
                    },
                    head: {
                        type: 'string',
                        description: 'Head branch for PR (defaults to current branch)'
                    },
                    draft: {
                        type: 'boolean',
                        description: 'Create PR as draft',
                        default: false
                    },
                    assignees: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'GitHub usernames to assign'
                    },
                    labels: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Labels to add'
                    },
                    reviewers: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'GitHub usernames to request review from'
                    },
                    prNumber: {
                        type: 'string',
                        description: 'PR number for edit operations'
                    },
                    issueNumber: {
                        type: 'string',
                        description: 'Issue number for edit operations'
                    },
                    mediaFiles: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                path: { type: 'string', description: 'File path to image or video' },
                                type: { type: 'string', enum: ['image', 'video'], description: 'Media type' },
                                maxSize: { type: 'number', description: 'Maximum size in bytes after compression' },
                                quality: { type: 'number', description: 'Compression quality (0-100 for images)' }
                            },
                            required: ['path', 'type']
                        },
                        description: 'Media files to compress and upload to GitHub release assets'
                    },
                    releaseTag: {
                        type: 'string',
                        description: 'GitHub release tag to upload assets to (auto-generated if not provided)'
                    },
                    workingDirectory: {
                        type: 'string',
                        description: 'Working directory for git operations',
                        default: process.cwd()
                    }
                },
                required: ['operation']
            },
            outputSchema: {
                type: 'object',
                properties: {
                    success: { type: 'boolean', description: 'Whether the operation succeeded' },
                    output: { type: 'string', description: 'Command output or formatted result' },
                    url: { type: 'string', description: 'URL to the created/modified PR or issue' },
                    mediaResults: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                originalPath: { type: 'string' },
                                uploadUrl: { type: 'string' },
                                compressionRatio: { type: 'number' },
                                error: { type: 'string' }
                            }
                        },
                        description: 'Results of media processing and upload'
                    }
                }
            }
        };
    }
    async execute(args, context) {
        const { operation, title, body, base, head, draft = false, assignees = [], labels = [], reviewers = [], prNumber, issueNumber, mediaFiles = [], releaseTag, workingDirectory = process.cwd() } = args;
        try {
            console.log(`🐙 [GITHUB] Executing operation: ${operation}`);
            // Check GitHub CLI availability for most operations
            if (operation !== 'check_auth') {
                const availability = await this.ghCli.checkAvailability();
                if (!availability.available || !availability.authenticated) {
                    const setupCommands = !availability.available
                        ? ['brew install gh', 'gh auth login --web']
                        : ['gh auth login --web'];
                    const setupInstructions = !availability.available
                        ? `**Step 1: Install GitHub CLI**
\`\`\`bash
# On macOS with Homebrew
brew install gh

# On Ubuntu/Debian
sudo apt install gh

# On Windows with Chocolatey
choco install gh

# Or download from: https://cli.github.com
\`\`\`

**Step 2: Authenticate with GitHub**
\`\`\`bash
gh auth login --web
\`\`\`
This will open your browser to complete authentication. If the browser doesn't open automatically, the command will provide a URL and code for manual authentication.`
                        : `**GitHub CLI Authentication Required**
\`\`\`bash
gh auth login --web
\`\`\`
This will open your browser to complete authentication. If the browser doesn't open automatically, the command will provide a URL and code for manual authentication.`;
                    return {
                        content: [{
                                type: 'text',
                                text: `❌ **GitHub CLI Setup Required**

${availability.error}

${setupInstructions}

**Alternative: Use execute_command tool**
You can run these commands using the execute_command tool:
${setupCommands.map((cmd, i) => `${i + 1}. \`execute_command\` with command: \`${cmd}\``).join('\n')}

After setup is complete, try running the GitHub operation again.`
                            }],
                        isError: true,
                        _meta: {
                            toolName: 'github_operations',
                            operation,
                            error: availability.error,
                            setupRequired: true,
                            setupCommands
                        }
                    };
                }
            }
            // Process media files if provided
            let processedMediaResults = [];
            let enhancedBody = body || '';
            if (mediaFiles.length > 0) {
                console.log(`🖼️ Processing ${mediaFiles.length} media files...`);
                const mediaFileObjects = mediaFiles.map((file) => ({
                    path: path_1.default.resolve(workingDirectory, file.path),
                    type: file.type,
                    originalSize: 0, // Will be set during compression
                    maxSize: file.maxSize,
                    quality: file.quality
                }));
                // Compress media files
                const compressedMedia = await this.compressor.compressFiles(mediaFileObjects);
                // Upload compressed files to GitHub release
                processedMediaResults = await this.assetManager.uploadFiles(compressedMedia, workingDirectory);
                // Add media to body
                const mediaMarkdown = processedMediaResults
                    .filter(media => !media.error)
                    .map(media => media.embedMarkdown)
                    .join('\n\n');
                if (mediaMarkdown) {
                    enhancedBody = enhancedBody ? `${enhancedBody}\n\n${mediaMarkdown}` : mediaMarkdown;
                }
                // Clean up temporary files
                await this.compressor.cleanup();
            }
            // Execute the requested operation
            let result;
            switch (operation) {
                case 'check_auth':
                    return await this.checkAuthentication();
                case 'create_pr':
                    if (!title) {
                        throw new Error('Title is required for creating a PR');
                    }
                    result = await this.ghCli.createPR({
                        title,
                        body: enhancedBody,
                        base,
                        head,
                        draft,
                        assignees,
                        labels,
                        reviewers,
                        workingDirectory
                    });
                    break;
                case 'edit_pr':
                    if (!prNumber) {
                        throw new Error('PR number is required for editing a PR');
                    }
                    result = await this.ghCli.editPR(prNumber, {
                        title,
                        body: enhancedBody,
                        addAssignees: assignees,
                        addLabels: labels,
                        addReviewers: reviewers,
                        workingDirectory
                    });
                    break;
                case 'create_issue':
                    if (!title) {
                        throw new Error('Title is required for creating an issue');
                    }
                    result = await this.ghCli.createIssue({
                        title,
                        body: enhancedBody,
                        assignees,
                        labels,
                        workingDirectory
                    });
                    break;
                case 'edit_issue':
                    if (!issueNumber) {
                        throw new Error('Issue number is required for editing an issue');
                    }
                    result = await this.ghCli.editIssue(issueNumber, {
                        title,
                        body: enhancedBody,
                        addAssignees: assignees,
                        addLabels: labels,
                        workingDirectory
                    });
                    break;
                case 'list_prs':
                    result = await this.ghCli.listPRs({ workingDirectory });
                    break;
                case 'repo_info':
                    result = await this.ghCli.getRepoInfo(workingDirectory);
                    break;
                default:
                    throw new Error(`Unsupported operation: ${operation}`);
            }
            // Extract URL from output if available
            const url = this.ghCli.extractUrl(result.stdout);
            // Format the response
            const formattedOutput = this.formatOperationResult(operation, result, processedMediaResults);
            return {
                content: [{
                        type: 'text',
                        text: formattedOutput,
                        mimeType: 'text/markdown'
                    }],
                isError: !result.success,
                _meta: {
                    toolName: 'github_operations',
                    operation,
                    success: result.success,
                    url,
                    mediaCount: processedMediaResults.length,
                    command: result.command
                }
            };
        }
        catch (error) {
            console.error(`❌ [GITHUB] Operation failed:`, error);
            return {
                content: [{
                        type: 'text',
                        text: `**GitHub Operation Failed**\n\n**Operation:** ${operation}\n**Error:** ${error.message}\n\n**Troubleshooting:**\n- Ensure you're in a Git repository\n- Check your GitHub CLI authentication\n- Verify file paths for media uploads\n- Ensure you have permissions for the repository`
                    }],
                isError: true,
                _meta: {
                    toolName: 'github_operations',
                    operation,
                    error: error.message
                }
            };
        }
    }
    async checkAuthentication() {
        const availability = await this.ghCli.checkAvailability();
        const statusIcon = availability.authenticated ? '✅' : '❌';
        const status = availability.authenticated ? 'Authenticated' : 'Not Authenticated';
        return {
            content: [{
                    type: 'text',
                    text: `**GitHub CLI Status**\n\n**Available:** ${availability.available ? '✅' : '❌'}\n**Authentication:** ${statusIcon} ${status}\n\n${availability.error ? `**Issue:** ${availability.error}\n\n**Solution:** Run \`gh auth login\` to authenticate` : '**Ready:** GitHub CLI is properly configured'}`
                }],
            isError: !availability.authenticated,
            _meta: {
                toolName: 'github_operations',
                operation: 'check_auth',
                available: availability.available,
                authenticated: availability.authenticated
            }
        };
    }
    formatOperationResult(operation, result, mediaResults) {
        const statusIcon = result.success ? '✅' : '❌';
        const status = result.success ? 'Success' : 'Failed';
        let output = `**GitHub ${operation.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase())}**\n\n`;
        output += `**Status:** ${statusIcon} ${status}\n`;
        // Extract and display URL if available
        const url = this.ghCli.extractUrl(result.stdout);
        if (url) {
            output += `**URL:** ${url}\n`;
        }
        // Add media processing results
        if (mediaResults.length > 0) {
            output += `\n**Media Processing Results:**\n`;
            mediaResults.forEach((media, index) => {
                const mediaStatus = media.error ? '❌' : '✅';
                const fileName = media.originalPath.split('/').pop() || 'unknown';
                output += `${index + 1}. ${mediaStatus} ${fileName}`;
                if (media.error) {
                    output += ` - ${media.error}`;
                }
                else {
                    output += ` - Uploaded successfully`;
                    if (media.compressionRatio) {
                        output += ` (${media.compressionRatio.toFixed(1)}% compressed)`;
                    }
                }
                output += '\n';
            });
        }
        // Add command output if it contains useful information
        if (result.stdout && !this.ghCli.extractUrl(result.stdout)) {
            output += `\n**Output:**\n\`\`\`\n${result.stdout}\n\`\`\``;
        }
        // Add error information if the command failed
        if (!result.success && result.stderr) {
            // Check for authentication errors and provide setup instructions
            if (result.stderr.includes('HTTP 401') ||
                result.stderr.includes('Bad credentials') ||
                result.stderr.includes('authentication required') ||
                result.stderr.includes('authentication failed')) {
                output += `\n**Authentication Error Detected**\n\n`;
                output += `${result.stderr}\n\n`;
                output += `**Setup Required:** GitHub CLI authentication has expired or is invalid.\n\n`;
                output += `**Quick Fix using execute_command tool:**\n`;
                output += `Use the \`execute_command\` tool with: \`gh auth login --web\`\n`;
                output += `*Note: If the browser doesn't open automatically, the tool will provide a URL and code*\n\n`;
                output += `**Manual Setup:**\n`;
                output += `1. Open your terminal\n`;
                output += `2. Run: \`gh auth login --web\`\n`;
                output += `3. If browser doesn't open, copy the provided code and visit the URL\n`;
                output += `4. Complete authentication in browser\n`;
                output += `5. Try your GitHub operation again\n\n`;
                output += `**Alternative methods:**\n`;
                output += `- \`gh auth login\` - Device flow (may require manual URL opening)\n`;
                output += `- \`gh auth status\` - Check current authentication status`;
            }
            else {
                output += `\n**Error Details:**\n\`\`\`\n${result.stderr}\n\`\`\``;
            }
        }
        return output;
    }
}
exports.GitHubOperationsTool = GitHubOperationsTool;
