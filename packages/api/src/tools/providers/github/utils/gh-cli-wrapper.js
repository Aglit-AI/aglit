"use strict";
/**
 * GitHub CLI Wrapper
 * Provides a clean interface for executing gh CLI commands
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.GitHubCLIWrapper = void 0;
const child_process_1 = require("child_process");
class GitHubCLIWrapper {
    constructor(ghPath = 'gh') {
        this.ghPath = ghPath;
    }
    /**
     * Check if gh CLI is installed and authenticated
     */
    async checkAvailability() {
        try {
            // Check if gh command exists
            const versionResult = await this.executeCommand(['--version'], { timeout: 5000 });
            if (!versionResult.success) {
                return {
                    available: false,
                    authenticated: false,
                    error: 'GitHub CLI (gh) is not installed or not in PATH'
                };
            }
            // Check authentication status
            const authResult = await this.executeCommand(['auth', 'status'], { timeout: 5000 });
            // More robust authentication check - look for failure indicators
            const hasAuthFailure = authResult.stderr.includes('Failed to log in') ||
                authResult.stderr.includes('token') && authResult.stderr.includes('invalid') ||
                authResult.stderr.includes('To re-authenticate, run:');
            const hasAuthSuccess = authResult.stderr.includes('Logged in') ||
                authResult.stdout.includes('Logged in');
            const authenticated = authResult.success && !hasAuthFailure && hasAuthSuccess;
            return {
                available: true,
                authenticated,
                error: authenticated ? undefined : 'GitHub CLI is not authenticated. Run `gh auth login` first.'
            };
        }
        catch (error) {
            return {
                available: false,
                authenticated: false,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }
    /**
     * Create a pull request
     */
    async createPR(options) {
        const args = ['pr', 'create'];
        args.push('--title', options.title);
        if (options.body) {
            args.push('--body', options.body);
        }
        if (options.base) {
            args.push('--base', options.base);
        }
        if (options.head) {
            args.push('--head', options.head);
        }
        if (options.draft) {
            args.push('--draft');
        }
        if (options.assignees && options.assignees.length > 0) {
            args.push('--assignee', options.assignees.join(','));
        }
        if (options.labels && options.labels.length > 0) {
            args.push('--label', options.labels.join(','));
        }
        if (options.reviewers && options.reviewers.length > 0) {
            args.push('--reviewer', options.reviewers.join(','));
        }
        return this.executeCommand(args, {
            workingDirectory: options.workingDirectory
        });
    }
    /**
     * Edit an existing pull request
     */
    async editPR(prNumber, options) {
        const args = ['pr', 'edit', prNumber];
        if (options.title) {
            args.push('--title', options.title);
        }
        if (options.body) {
            args.push('--body', options.body);
        }
        if (options.addAssignees && options.addAssignees.length > 0) {
            args.push('--add-assignee', options.addAssignees.join(','));
        }
        if (options.removeAssignees && options.removeAssignees.length > 0) {
            args.push('--remove-assignee', options.removeAssignees.join(','));
        }
        if (options.addLabels && options.addLabels.length > 0) {
            args.push('--add-label', options.addLabels.join(','));
        }
        if (options.removeLabels && options.removeLabels.length > 0) {
            args.push('--remove-label', options.removeLabels.join(','));
        }
        if (options.addReviewers && options.addReviewers.length > 0) {
            args.push('--add-reviewer', options.addReviewers.join(','));
        }
        if (options.removeReviewers && options.removeReviewers.length > 0) {
            args.push('--remove-reviewer', options.removeReviewers.join(','));
        }
        return this.executeCommand(args, {
            workingDirectory: options.workingDirectory
        });
    }
    /**
     * Create an issue
     */
    async createIssue(options) {
        const args = ['issue', 'create'];
        args.push('--title', options.title);
        if (options.body) {
            args.push('--body', options.body);
        }
        if (options.assignees && options.assignees.length > 0) {
            args.push('--assignee', options.assignees.join(','));
        }
        if (options.labels && options.labels.length > 0) {
            args.push('--label', options.labels.join(','));
        }
        return this.executeCommand(args, {
            workingDirectory: options.workingDirectory
        });
    }
    /**
     * Edit an existing issue
     */
    async editIssue(issueNumber, options) {
        const args = ['issue', 'edit', issueNumber];
        if (options.title) {
            args.push('--title', options.title);
        }
        if (options.body) {
            args.push('--body', options.body);
        }
        if (options.addAssignees && options.addAssignees.length > 0) {
            args.push('--add-assignee', options.addAssignees.join(','));
        }
        if (options.removeAssignees && options.removeAssignees.length > 0) {
            args.push('--remove-assignee', options.removeAssignees.join(','));
        }
        if (options.addLabels && options.addLabels.length > 0) {
            args.push('--add-label', options.addLabels.join(','));
        }
        if (options.removeLabels && options.removeLabels.length > 0) {
            args.push('--remove-label', options.removeLabels.join(','));
        }
        return this.executeCommand(args, {
            workingDirectory: options.workingDirectory
        });
    }
    /**
     * Get repository information
     */
    async getRepoInfo(workingDirectory) {
        return this.executeCommand(['repo', 'view', '--json', 'name,owner,url'], {
            workingDirectory
        });
    }
    /**
     * Get current branch name
     */
    async getCurrentBranch(workingDirectory) {
        return this.executeCommand(['repo', 'view', '--json', 'defaultBranchRef'], {
            workingDirectory
        });
    }
    /**
     * List pull requests
     */
    async listPRs(options = {}) {
        const args = ['pr', 'list'];
        if (options.state) {
            args.push('--state', options.state);
        }
        if (options.limit) {
            args.push('--limit', options.limit.toString());
        }
        args.push('--json', 'number,title,url,state,createdAt');
        return this.executeCommand(args, {
            workingDirectory: options.workingDirectory
        });
    }
    /**
     * Execute a generic gh CLI command
     */
    async executeCommand(args, options = {}) {
        const { workingDirectory = process.cwd(), timeout = 30000, extraArgs = [] } = options;
        const allArgs = [...args, ...extraArgs];
        const command = `${this.ghPath} ${allArgs.join(' ')}`;
        console.log(`🔧 Executing GitHub CLI: ${command}`);
        return new Promise((resolve) => {
            const child = (0, child_process_1.spawn)(this.ghPath, allArgs, {
                cwd: workingDirectory,
                stdio: ['pipe', 'pipe', 'pipe'],
                env: { ...process.env }
            });
            let stdout = '';
            let stderr = '';
            let timeoutId = null;
            if (timeout > 0) {
                timeoutId = setTimeout(() => {
                    child.kill('SIGTERM');
                    resolve({
                        success: false,
                        stdout,
                        stderr: stderr + '\nProcess timed out',
                        exitCode: -1,
                        command
                    });
                }, timeout);
            }
            child.stdout?.on('data', (data) => {
                stdout += data.toString();
            });
            child.stderr?.on('data', (data) => {
                stderr += data.toString();
            });
            child.on('close', (code) => {
                if (timeoutId) {
                    clearTimeout(timeoutId);
                }
                const exitCode = code !== null ? code : -1;
                const success = exitCode === 0;
                console.log(`${success ? '✅' : '❌'} GitHub CLI command completed: exit code ${exitCode}`);
                if (!success && stderr) {
                    console.error(`GitHub CLI stderr:`, stderr);
                }
                resolve({
                    success,
                    stdout: stdout.trim(),
                    stderr: stderr.trim(),
                    exitCode,
                    command
                });
            });
            child.on('error', (error) => {
                if (timeoutId) {
                    clearTimeout(timeoutId);
                }
                console.error(`❌ GitHub CLI process error:`, error);
                resolve({
                    success: false,
                    stdout,
                    stderr: stderr + `\nProcess error: ${error.message}`,
                    exitCode: -1,
                    command
                });
            });
        });
    }
    /**
     * Extract URL from command output
     */
    extractUrl(output) {
        // Look for URLs in the output
        const urlRegex = /https:\/\/github\.com\/[^\s]+/;
        const match = output.match(urlRegex);
        return match ? match[0] : null;
    }
    /**
     * Create a GitHub release
     */
    async createRelease(options) {
        const args = ['release', 'create', options.tag];
        if (options.title) {
            args.push('--title', options.title);
        }
        if (options.notes) {
            args.push('--notes', options.notes);
        }
        if (options.draft) {
            args.push('--draft');
        }
        if (options.prerelease) {
            args.push('--prerelease');
        }
        return this.executeCommand(args, {
            workingDirectory: options.workingDirectory
        });
    }
    /**
     * Upload assets to a GitHub release
     */
    async uploadReleaseAsset(options) {
        const args = ['release', 'upload', options.tag, ...options.files];
        if (options.clobber) {
            args.push('--clobber');
        }
        return this.executeCommand(args, {
            workingDirectory: options.workingDirectory
        });
    }
    /**
     * Check if a release exists
     */
    async checkReleaseExists(tag, workingDirectory) {
        try {
            const result = await this.executeCommand(['release', 'view', tag, '--json', 'url'], {
                workingDirectory
            });
            if (result.success) {
                const releaseData = this.parseJsonOutput(result.stdout);
                return {
                    exists: true,
                    url: releaseData?.url
                };
            }
            return { exists: false };
        }
        catch (error) {
            return { exists: false };
        }
    }
    /**
     * Generate a GitHub asset URL for a release
     */
    generateAssetUrl(repoUrl, tag, filename) {
        // Convert repo URL to raw asset URL format
        // https://github.com/owner/repo -> https://github.com/owner/repo/releases/download/tag/filename
        const baseUrl = repoUrl.replace(/\.git$/, '');
        return `${baseUrl}/releases/download/${tag}/${filename}`;
    }
    /**
     * Parse JSON output from gh CLI
     */
    parseJsonOutput(output) {
        try {
            return JSON.parse(output);
        }
        catch (error) {
            console.warn('Failed to parse GitHub CLI JSON output:', error);
            return null;
        }
    }
}
exports.GitHubCLIWrapper = GitHubCLIWrapper;
