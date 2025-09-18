"use strict";
/**
 * Enhanced PR Creation Tool
 * Simplified interface for creating PRs with automatic media handling
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.EnhancedPRTool = void 0;
const github_operations_1 = require("./github-operations");
class EnhancedPRTool {
    constructor() {
        this.githubOps = new github_operations_1.GitHubOperationsTool();
    }
    getToolDefinition() {
        return {
            id: 'github_create_pr_with_media',
            name: 'Create GitHub PR with Media',
            description: 'Create a GitHub pull request with automatic image/video compression and upload. Perfect for PRs that need screenshots, demos, or documentation images.',
            category: 'github',
            providerId: 'GitHub',
            inputSchema: {
                type: 'object',
                properties: {
                    title: {
                        type: 'string',
                        description: 'Pull request title'
                    },
                    description: {
                        type: 'string',
                        description: 'Pull request description/body'
                    },
                    baseBranch: {
                        type: 'string',
                        description: 'Target branch (e.g., main, develop). Defaults to repository default branch.'
                    },
                    headBranch: {
                        type: 'string',
                        description: 'Source branch. Defaults to current branch.'
                    },
                    isDraft: {
                        type: 'boolean',
                        description: 'Create as draft PR',
                        default: false
                    },
                    assignees: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'GitHub usernames to assign to this PR'
                    },
                    labels: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Labels to add to the PR'
                    },
                    reviewers: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'GitHub usernames to request review from'
                    },
                    screenshots: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Paths to screenshot/image files to include in PR description'
                    },
                    videos: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Paths to video files to include in PR description'
                    },
                    autoOptimize: {
                        type: 'boolean',
                        description: 'Automatically optimize media files for web viewing',
                        default: true
                    },
                    uploadService: {
                        type: 'string',
                        description: 'Service to use for media uploads',
                        enum: ['file.io', '0x0.st', 'transfer.sh'],
                        default: 'file.io'
                    }
                },
                required: ['title']
            },
            outputSchema: {
                type: 'object',
                properties: {
                    success: { type: 'boolean', description: 'Whether PR was created successfully' },
                    prUrl: { type: 'string', description: 'URL to the created pull request' },
                    prNumber: { type: 'string', description: 'Pull request number' },
                    mediaUploaded: { type: 'number', description: 'Number of media files uploaded' },
                    totalSavings: { type: 'string', description: 'Total file size savings from compression' }
                }
            }
        };
    }
    async execute(args, context) {
        const { title, description = '', baseBranch, headBranch, isDraft = false, assignees = [], labels = [], reviewers = [], screenshots = [], videos = [], autoOptimize = true, uploadService = 'file.io' } = args;
        try {
            console.log(`📝 [GITHUB-PR] Creating enhanced PR: ${title}`);
            // Combine screenshots and videos into mediaFiles array
            const mediaFiles = [
                ...screenshots.map((path) => ({ path, type: 'image' })),
                ...videos.map((path) => ({ path, type: 'video' }))
            ];
            // Set compression options if auto-optimize is enabled
            if (autoOptimize) {
                mediaFiles.forEach(file => {
                    if (file.type === 'image') {
                        file.maxSize = 1024 * 1024; // 1MB for images
                        file.quality = 85; // Good quality with reasonable compression
                    }
                    else if (file.type === 'video') {
                        file.maxSize = 10 * 1024 * 1024; // 10MB for videos
                    }
                });
            }
            // Enhance the description with media instructions
            let enhancedDescription = description;
            if (mediaFiles.length > 0) {
                enhancedDescription += '\n\n---\n\n';
                if (screenshots.length > 0) {
                    enhancedDescription += '## Screenshots\n\n';
                    enhancedDescription += '*Images will be automatically compressed and embedded below:*\n\n';
                }
                if (videos.length > 0) {
                    enhancedDescription += '## Demo Videos\n\n';
                    enhancedDescription += '*Videos will be automatically compressed and linked below:*\n\n';
                }
            }
            // Use the GitHub operations tool to create the PR
            const result = await this.githubOps.execute({
                operation: 'create_pr',
                title,
                body: enhancedDescription,
                base: baseBranch,
                head: headBranch,
                draft: isDraft,
                assignees,
                labels,
                reviewers,
                mediaFiles,
                uploadService
            }, context);
            // Extract additional information for enhanced response
            const prUrl = result._meta?.url;
            const mediaCount = result._meta?.mediaCount || 0;
            // Calculate total savings if available
            let totalSavings = 'Not calculated';
            if (result._meta && typeof result._meta === 'object' && 'mediaResults' in result._meta) {
                const mediaResults = result._meta.mediaResults || [];
                const totalOriginal = mediaResults.reduce((sum, media) => sum + (media.originalSize || 0), 0);
                const totalFinal = mediaResults.reduce((sum, media) => sum + (media.finalSize || 0), 0);
                if (totalOriginal > 0) {
                    const savingsPercent = ((totalOriginal - totalFinal) / totalOriginal * 100).toFixed(1);
                    totalSavings = `${savingsPercent}% (${this.formatBytes(totalOriginal - totalFinal)} saved)`;
                }
            }
            // Extract PR number from URL if available
            let prNumber = 'Unknown';
            if (prUrl && typeof prUrl === 'string') {
                const match = prUrl.match(/\/pull\/(\d+)/);
                if (match) {
                    prNumber = match[1];
                }
            }
            // Create enhanced response
            const enhancedContent = this.formatEnhancedResponse({
                success: !result.isError,
                title,
                prUrl: prUrl || undefined,
                prNumber,
                mediaCount,
                totalSavings,
                originalOutput: result.content[0]?.text || ''
            });
            return {
                content: [{
                        type: 'text',
                        text: enhancedContent,
                        mimeType: 'text/markdown'
                    }],
                isError: result.isError,
                _meta: {
                    toolName: 'github_create_pr_with_media',
                    success: !result.isError,
                    prUrl,
                    prNumber,
                    mediaUploaded: mediaCount,
                    totalSavings,
                    ...result._meta
                }
            };
        }
        catch (error) {
            console.error(`❌ [GITHUB-PR] Enhanced PR creation failed:`, error);
            return {
                content: [{
                        type: 'text',
                        text: `**Enhanced PR Creation Failed**\n\n**Error:** ${error.message}\n\n**Suggestions:**\n- Ensure you're in a Git repository\n- Check that GitHub CLI is authenticated (\`gh auth status\`)\n- Verify media file paths exist\n- Make sure you have push permissions to the repository`
                    }],
                isError: true,
                _meta: {
                    toolName: 'github_create_pr_with_media',
                    error: error.message
                }
            };
        }
    }
    formatEnhancedResponse(data) {
        const { success, title, prUrl, prNumber, mediaCount, totalSavings, originalOutput } = data;
        if (!success) {
            return originalOutput; // Return original error message
        }
        let output = `# 🎉 Pull Request Created Successfully!\n\n`;
        output += `**Title:** ${title}\n`;
        output += `**PR Number:** #${prNumber}\n`;
        if (prUrl) {
            output += `**URL:** [View PR](${prUrl})\n`;
        }
        if (mediaCount > 0) {
            output += `\n## 📎 Media Processing Summary\n\n`;
            output += `- **Files Uploaded:** ${mediaCount}\n`;
            output += `- **Size Optimization:** ${totalSavings}\n`;
            output += `- **Status:** All media files have been automatically compressed and embedded in your PR\n`;
        }
        output += `\n## ✅ Next Steps\n\n`;
        output += `1. **Review:** Check the PR description to ensure media files display correctly\n`;
        output += `2. **Test:** Verify your changes work as expected\n`;
        output += `3. **Request Review:** Add reviewers if not already assigned\n`;
        output += `4. **Monitor:** Watch for CI/CD pipeline results\n`;
        if (prUrl) {
            output += `\n[🔗 Open PR in GitHub](${prUrl})`;
        }
        return output;
    }
    formatBytes(bytes) {
        if (bytes === 0)
            return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
    }
}
exports.EnhancedPRTool = EnhancedPRTool;
