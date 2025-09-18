"use strict";
/**
 * Execute Command Tool
 * Provides secure terminal command execution with streaming support
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExecuteCommandTool = void 0;
const child_process_1 = require("child_process");
const security_1 = require("../utils/security");
const common_1 = require("../utils/common");
const background_schema_utils_1 = require("../../../utils/background-schema-utils");
const tsyringe_1 = require("tsyringe");
const terminal_profile_service_1 = require("../../../../services/terminal-profile-service");
class ExecuteCommandTool {
    constructor() {
        this.runningProcesses = new Map();
        // Clean up processes on exit
        process.on('exit', () => {
            this.cleanup();
        });
        process.on('SIGINT', () => {
            this.cleanup();
            process.exit(0);
        });
    }
    /**
     * Validate command against terminal profile security settings
     * Supports both whitelist (if allowedCommands is provided) and blacklist mode
     */
    validateCommandAgainstProfile(command, securitySettings) {
        const baseCommand = command.trim().split(' ')[0]; // Get the base command (e.g., 'ls' from 'ls -la')
        // Check blocked commands first (highest priority)
        if (securitySettings.blockedCommands && securitySettings.blockedCommands.length > 0) {
            for (const blockedCommand of securitySettings.blockedCommands) {
                if (command.startsWith(blockedCommand) || baseCommand === blockedCommand) {
                    return {
                        allowed: false,
                        reason: `Command '${blockedCommand}' is explicitly blocked by this terminal profile`,
                        suggestion: `Try using an alternative command or ask an administrator to modify the profile settings.`
                    };
                }
            }
        }
        // If allowedCommands is specified and not empty, use whitelist mode
        if (securitySettings.allowedCommands && securitySettings.allowedCommands.length > 0) {
            const isAllowed = securitySettings.allowedCommands.some((allowedCommand) => {
                return baseCommand === allowedCommand || command.startsWith(allowedCommand + ' ');
            });
            if (!isAllowed) {
                return {
                    allowed: false,
                    reason: `Command '${baseCommand}' is not in the allowed commands list for this terminal profile`,
                    suggestion: `Allowed commands: ${securitySettings.allowedCommands.join(', ')}`
                };
            }
        }
        // If no allowedCommands specified or allowAllCommands is true, allow all commands (except blocked ones)
        return { allowed: true };
    }
    getToolDefinition() {
        const baseSchema = {
            type: 'object',
            properties: {
                command: {
                    type: 'string',
                    description: 'The command to execute (e.g., "ls -la", "npm install", "git status")'
                },
                workingDirectory: {
                    type: 'string',
                    description: 'Working directory for command execution. Defaults to home directory.',
                    default: '~'
                },
                timeout: {
                    type: 'number',
                    description: 'Command timeout in milliseconds (optional, 0 = no timeout)',
                    default: 0
                },
                streaming: {
                    type: 'boolean',
                    description: 'Enable streaming output for long-running commands',
                    default: false
                },
                environment: {
                    type: 'object',
                    description: 'Additional environment variables',
                    additionalProperties: { type: 'string' }
                },
                terminalProfile: {
                    type: 'string',
                    description: 'Terminal profile ID to use for security settings and configuration'
                }
            },
            required: ['command']
        };
        // Add background execution options with recommended settings for long-running commands
        const enhancedSchema = (0, background_schema_utils_1.addBackgroundOptions)(baseSchema, 120000, true);
        return {
            id: 'execute_command',
            name: 'Run Command',
            description: 'Execute a terminal command with streaming output support. Use for running shell commands, scripts, and system operations. Supports background execution for long-running commands.',
            category: 'terminal',
            providerId: 'Terminal',
            inputSchema: enhancedSchema,
            outputSchema: {
                type: 'object',
                properties: {
                    stdout: { type: 'string', description: 'Standard output' },
                    stderr: { type: 'string', description: 'Standard error output' },
                    exitCode: { type: 'number', description: 'Process exit code' },
                    success: { type: 'boolean', description: 'Whether command succeeded' },
                    pid: { type: 'number', description: 'Process ID' }
                }
            },
            security: {
                type: 'object',
                properties: {
                    allowedDirectories: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Whitelist of allowed directories for command execution (supports $HOME, ~). Uses rbash restricted shell for command security.',
                        default: []
                    },
                    preventSystemPackageManagers: {
                        type: 'boolean',
                        description: 'Block system package managers (brew, apt, etc.) via restricted PATH',
                        default: true
                    },
                    maxTimeout: {
                        type: 'number',
                        description: 'Maximum allowed timeout in seconds (0 = no limit)',
                        default: 0
                    }
                }
            }
        };
    }
    async execute(args, context) {
        const { command, workingDirectory, timeout = 0, streaming = false, environment = {}, terminalProfile, claudeCliMode = false // Flag for Claude CLI-specific progress parsing
         } = args;
        // Get terminal profile settings if provided
        let profileSettings = null;
        if (terminalProfile) {
            try {
                const terminalProfileService = tsyringe_1.container.resolve(terminal_profile_service_1.TerminalProfileService);
                const profile = await terminalProfileService.getProfile(terminalProfile);
                if (profile?.settings?.securitySettings) {
                    profileSettings = profile.settings.securitySettings;
                    // Mark profile as used
                    await terminalProfileService.markProfileAsUsed(terminalProfile);
                    console.log(`🔒 [EXECUTE-COMMAND] Using terminal profile: ${profile.name}`);
                }
            }
            catch (error) {
                console.warn(`⚠️ [EXECUTE-COMMAND] Failed to load terminal profile ${terminalProfile}:`, error);
            }
        }
        // Get tool security configuration from context (fallback to profile settings)
        const securitySettings = context?.toolContext?.securitySettings || {};
        const { allowedDirectories = profileSettings?.allowedDirectories || [], maxTimeout = profileSettings?.timeoutSeconds || 0 } = securitySettings;
        // Validate command against profile restrictions if profile is used
        if (profileSettings) {
            const commandValidation = this.validateCommandAgainstProfile(command, profileSettings);
            if (!commandValidation.allowed) {
                return {
                    content: [{
                            type: 'text',
                            text: `🚫 **Command Blocked by Security Profile**

**Command:** \`${command}\`
**Reason:** ${commandValidation.reason}

${commandValidation.suggestion || 'Please use an allowed command or modify the terminal profile security settings.'}`
                        }],
                    isError: true,
                    _meta: {
                        toolName: 'execute_command',
                        blocked: true,
                        reason: commandValidation.reason,
                        terminalProfile
                    }
                };
            }
        }
        // Use profile's default working directory if none specified
        let effectiveWorkingDir = workingDirectory;
        if (!effectiveWorkingDir && profileSettings?.workingDirectory) {
            effectiveWorkingDir = profileSettings.workingDirectory;
            console.log(`📁 [EXECUTE-COMMAND] Using profile default working directory: ${effectiveWorkingDir}`);
        }
        // Validate working directory (rbash will handle most security)
        const safeWorkingDir = this.validateWorkingDirectory(effectiveWorkingDir, allowedDirectories);
        // Apply timeout limits
        let effectiveTimeout = timeout;
        if (maxTimeout > 0 && (timeout === 0 || timeout > maxTimeout * 1000)) {
            effectiveTimeout = maxTimeout * 1000;
        }
        // rbash will handle command security via PATH and built-in restrictions
        const commandName = common_1.TerminalUtils.extractCommandName(command);
        const isLongRunning = common_1.TerminalUtils.isLongRunningCommand(command);
        console.log(`🖥️  [TERMINAL] Executing: "${security_1.TerminalSecurity.sanitizeForLogging(command)}" in ${safeWorkingDir}`);
        return new Promise((resolve) => {
            // Use appropriate shell based on profile settings
            const secureEnv = this.buildSecureEnvironment(environment, securitySettings, safeWorkingDir, profileSettings);
            const shellPath = profileSettings?.useRestrictedShell ? '/bin/rbash' : '/bin/bash';
            const shellArgs = profileSettings?.useRestrictedShell ? ['-c', command] : ['--restricted', '-c', command];
            console.log(`🐚 [EXECUTE-COMMAND] Using shell: ${shellPath} ${profileSettings?.useRestrictedShell ? '(rbash)' : '(bash --restricted)'}`);
            const childProcess = (0, child_process_1.spawn)(shellPath, shellArgs, {
                cwd: safeWorkingDir,
                stdio: ['pipe', 'pipe', 'pipe'],
                env: secureEnv
            });
            if (!childProcess.pid) {
                resolve({
                    content: [{
                            type: 'text',
                            text: `❌ **Process Start Failed**\n\nUnable to get process ID for command: ${command}`
                        }],
                    isError: true
                });
                return;
            }
            const processInfo = {
                pid: childProcess.pid,
                command: commandName,
                startTime: new Date(),
                process: childProcess
            };
            this.runningProcesses.set(childProcess.pid, processInfo);
            let stdout = '';
            let stderr = '';
            const startTime = Date.now();
            // Optional timeout setup (only if effectiveTimeout > 0)
            let timeoutId = null;
            if (effectiveTimeout > 0) {
                timeoutId = setTimeout(() => {
                    console.log(`⏱️ [TERMINAL] Command timeout after ${common_1.TerminalUtils.formatDuration(effectiveTimeout)}: ${commandName}`);
                    // Graceful termination first
                    childProcess.kill('SIGTERM');
                    // Force kill after 5 seconds
                    setTimeout(() => {
                        if (!childProcess.killed) {
                            childProcess.kill('SIGKILL');
                        }
                    }, 5000);
                }, effectiveTimeout);
            }
            childProcess.stdout?.on('data', (data) => {
                const output = data.toString();
                stdout += output;
                if (streaming && context?.streamUpdate) {
                    context.streamUpdate('stdout', {
                        data: output,
                        pid: childProcess.pid || 0,
                        command: commandName
                    });
                    // Claude CLI-specific progress detection
                    if (claudeCliMode) {
                        const lowerOutput = output.toLowerCase();
                        let phase = 'executing';
                        let message = 'Claude CLI is running...';
                        let progress = 50;
                        // Detect specific phases based on output patterns
                        if (lowerOutput.includes('starting') || lowerOutput.includes('initializing')) {
                            phase = 'starting';
                            message = 'Starting Claude CLI...';
                            progress = 10;
                        }
                        else if (lowerOutput.includes('browser') || lowerOutput.includes('playwright')) {
                            phase = 'browser_init';
                            message = 'Initializing browser session...';
                            progress = 20;
                        }
                        else if (lowerOutput.includes('navigating') || lowerOutput.includes('loading page')) {
                            phase = 'navigation';
                            message = 'Navigating to target page...';
                            progress = 30;
                        }
                        else if (lowerOutput.includes('analyzing') || lowerOutput.includes('inspecting')) {
                            phase = 'analysis';
                            message = 'Analyzing page content...';
                            progress = 60;
                        }
                        else if (lowerOutput.includes('console') || lowerOutput.includes('logs')) {
                            phase = 'console_logs';
                            message = 'Capturing console logs...';
                            progress = 70;
                        }
                        else if (lowerOutput.includes('network') || lowerOutput.includes('requests')) {
                            phase = 'network_analysis';
                            message = 'Analyzing network requests...';
                            progress = 80;
                        }
                        else if (lowerOutput.includes('generating') || lowerOutput.includes('processing')) {
                            phase = 'ai_processing';
                            message = 'Generating AI analysis...';
                            progress = 90;
                        }
                        // Send structured progress update
                        context.streamUpdate('progress', {
                            phase,
                            message,
                            progress,
                            rawOutput: output.trim(),
                            command: commandName
                        });
                    }
                }
            });
            childProcess.stderr?.on('data', (data) => {
                const output = data.toString();
                stderr += output;
                if (streaming && context?.streamUpdate) {
                    context.streamUpdate('stderr', {
                        data: output,
                        pid: childProcess.pid || 0,
                        command: commandName
                    });
                }
            });
            childProcess.on('close', (code) => {
                if (timeoutId) {
                    clearTimeout(timeoutId);
                }
                if (childProcess.pid) {
                    this.runningProcesses.delete(childProcess.pid);
                }
                const executionTime = Date.now() - startTime;
                const exitCode = code !== null ? code : -1;
                const success = exitCode === 0;
                console.log(`🖥️  [TERMINAL] Command "${commandName}" completed: code=${code}, time=${common_1.TerminalUtils.formatDuration(executionTime)}`);
                // Sanitize outputs
                const sanitizedStdout = common_1.TerminalUtils.sanitizeOutput(stdout);
                const sanitizedStderr = common_1.TerminalUtils.sanitizeOutput(stderr);
                const result = {
                    content: [{
                            type: 'text',
                            text: this.formatExecutionResult({
                                command,
                                workingDirectory: safeWorkingDir,
                                exitCode,
                                success,
                                executionTime,
                                stdout: sanitizedStdout,
                                stderr: sanitizedStderr,
                                isLongRunning
                            })
                        }],
                    isError: !success,
                    _meta: {
                        toolName: 'execute_command',
                        command: security_1.TerminalSecurity.sanitizeForLogging(command),
                        workingDirectory: safeWorkingDir,
                        exitCode,
                        success,
                        pid: childProcess.pid || 0,
                        executionTime,
                        outputLength: stdout.length,
                        errorLength: stderr.length,
                        isLongRunning
                    }
                };
                resolve(result);
            });
            childProcess.on('error', (error) => {
                if (timeoutId) {
                    clearTimeout(timeoutId);
                }
                if (childProcess.pid) {
                    this.runningProcesses.delete(childProcess.pid);
                }
                const executionTime = Date.now() - startTime;
                console.error(`🖥️  [TERMINAL] Process error after ${common_1.TerminalUtils.formatDuration(executionTime)}:`, error);
                resolve({
                    content: [{
                            type: 'text',
                            text: `**Terminal Command Failed**

**Command:** \`${command}\`
**Working Directory:** ${safeWorkingDir}
**Error:** ${error.message}
**Execution Time:** ${common_1.TerminalUtils.formatDuration(executionTime)}

**Common Issues:**
- Command not found in PATH
- Invalid command syntax
- Working directory doesn't exist
- Permission denied
- Required dependencies not installed`
                        }],
                    isError: true,
                    _meta: {
                        toolName: 'execute_command',
                        command: security_1.TerminalSecurity.sanitizeForLogging(command),
                        workingDirectory: safeWorkingDir,
                        error: error.message,
                        executionTime
                    }
                });
            });
        });
    }
    formatExecutionResult(result) {
        const statusIcon = result.success ? '✅' : '❌';
        const longRunningNote = result.isLongRunning && result.success
            ? '📍 **Note:** This appears to be a long-running command. It may continue in the background.\n'
            : '';
        // Check for GitHub authentication patterns in stderr
        const isGitHubAuth = result.command.includes('gh auth login') &&
            result.stderr.includes('First copy your one-time code:');
        if (isGitHubAuth) {
            // Extract the code and URL from stderr
            const codeMatch = result.stderr.match(/First copy your one-time code:\s*([A-Z0-9-]+)/);
            const urlMatch = result.stderr.match(/Open this URL.*?:\s*(https:\/\/github\.com\/login\/device)/);
            const code = codeMatch ? codeMatch[1] : 'CODE_NOT_FOUND';
            const url = urlMatch ? urlMatch[1] : 'https://github.com/login/device';
            return `**GitHub Authentication Required**

**Command:** \`${result.command}\`
**Working Directory:** ${result.workingDirectory}
**Execution Time:** ${common_1.TerminalUtils.formatDuration(result.executionTime)}
**Status:** 🔐 Waiting for Browser Authentication

**🚀 Quick Setup:**
1. **Copy this code:** \`${code}\`
2. **Visit this URL:** ${url}
3. **Paste the code** in your browser to complete authentication
4. **Return here** - authentication will complete automatically

**What's happening:**
- GitHub CLI is waiting for you to authorize access via browser
- Once you complete the web flow, the command will finish
- You can then use all GitHub operations successfully

${result.stderr ? `\n**Authentication Details:**\n\`\`\`\n${result.stderr.trim()}\n\`\`\`` : ''}`;
        }
        // Default formatting for other commands
        return `**Terminal Command Execution**

**Command:** \`${result.command}\`
**Working Directory:** ${result.workingDirectory}
**Exit Code:** ${result.exitCode}
**Execution Time:** ${common_1.TerminalUtils.formatDuration(result.executionTime)}
**Status:** ${statusIcon} ${result.success ? 'Success' : 'Failed'}
${longRunningNote}
${result.stdout ? `**Output:**\n\`\`\`\n${result.stdout.trim()}\n\`\`\`` : ''}
${result.stderr ? `\n**Error Output:**\n\`\`\`\n${result.stderr.trim()}\n\`\`\`` : ''}`;
    }
    /**
     * Get currently running processes
     */
    getRunningProcesses() {
        return Array.from(this.runningProcesses.values());
    }
    /**
     * Kill a specific running process
     */
    killProcess(pid, signal = 'SIGTERM') {
        const processInfo = this.runningProcesses.get(pid);
        if (!processInfo) {
            return false;
        }
        try {
            processInfo.process.kill(signal);
            return true;
        }
        catch (error) {
            console.error(`Failed to kill process ${pid}:`, error);
            return false;
        }
    }
    /**
     * Validate working directory against allowed directories
     */
    validateWorkingDirectory(workingDirectory, allowedDirectories) {
        const safeWorkingDir = common_1.TerminalUtils.getSafeWorkingDirectory(workingDirectory);
        // If no restrictions, allow any directory
        if (allowedDirectories.length === 0) {
            return safeWorkingDir;
        }
        // Expand environment variables in allowed directories
        const expandedAllowedDirs = allowedDirectories.map((dir) => {
            return dir.replace(/\$\{([^}]+)\}/g, (match, varName) => process.env[varName] || match)
                .replace(/\$([A-Z_][A-Z0-9_]*)/g, (match, varName) => process.env[varName] || match)
                .replace(/^~/, process.env.HOME || '~');
        });
        const isAllowed = expandedAllowedDirs.some((allowedDir) => safeWorkingDir === allowedDir || safeWorkingDir.startsWith(allowedDir + '/'));
        if (!isAllowed) {
            // Use first allowed directory as fallback
            return expandedAllowedDirs[0] || process.env.HOME || '/tmp';
        }
        return safeWorkingDir;
    }
    /**
     * Build secure environment for rbash execution
     */
    buildSecureEnvironment(additionalEnv, securitySettings, workingDirectory, profileSettings) {
        const homeDir = process.env.HOME || '/tmp';
        // Create restricted PATH based on security settings
        const securePath = this.buildSecurePath(securitySettings);
        return {
            // Keep only essential environment variables
            HOME: homeDir,
            USER: process.env.USER || 'unknown',
            LANG: process.env.LANG || 'en_US.UTF-8',
            PATH: securePath,
            PWD: workingDirectory,
            // Set shell to restricted bash
            SHELL: '/bin/bash',
            // Disable command history and completion for security
            HISTFILE: '/dev/null',
            HISTSIZE: '0',
            HISTFILESIZE: '0',
            // Disable dangerous features
            BASH_ENV: '',
            ENV: '',
            // Prevent common escape mechanisms
            EDITOR: '/bin/false',
            VISUAL: '/bin/false',
            PAGER: '/bin/cat',
            BROWSER: '/bin/false',
            // Add profile environment variables if specified
            ...(profileSettings?.environmentVariables || {}),
            // Add any safe additional environment variables
            ...Object.fromEntries(Object.entries(additionalEnv).filter(([key, value]) => this.isSafeEnvVariable(key, value)))
        };
    }
    /**
     * Build secure PATH based on security settings
     */
    buildSecurePath(securitySettings) {
        const allowedDirectories = securitySettings.allowedDirectories || [];
        const preventSystemPackageManagers = securitySettings.preventSystemPackageManagers === true;
        // Start with minimal safe PATH
        const safePaths = ['/usr/bin', '/bin'];
        // For web development, we need node/npm but not system package managers like brew
        const isWebDevelopment = allowedDirectories.some((dir) => dir.includes('Projects') || dir.includes('workspace') || dir.includes('development'));
        if (isWebDevelopment) {
            // Create a filtered /usr/local/bin that excludes dangerous commands
            // We'll rely on rbash to prevent PATH modification and directory access
            if (!preventSystemPackageManagers) {
                // Only add if system package managers are explicitly allowed
                safePaths.push('/usr/local/bin');
            }
            else {
                // For web dev with package manager restrictions, we could create
                // a symlink directory with only safe commands, but for now just use basic PATH
                // This means node/npm won't be available, which is acceptable for security
            }
        }
        console.log(`🔒 [RBASH] Built secure PATH: ${safePaths.join(':')}`);
        return safePaths.join(':');
    }
    /**
     * Check if environment variable is safe to pass through
     */
    isSafeEnvVariable(key, value) {
        // Block dangerous environment variables
        const dangerousVars = [
            'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES',
            'DYLD_LIBRARY_PATH', 'PYTHONPATH', 'RUBYLIB', 'PERL5LIB'
        ];
        if (dangerousVars.includes(key)) {
            return false;
        }
        // Block variables that might contain secrets
        if (key.toLowerCase().includes('secret') ||
            key.toLowerCase().includes('password') ||
            key.toLowerCase().includes('key') ||
            key.toLowerCase().includes('token')) {
            return false;
        }
        return true;
    }
    /**
     * Clean up all running processes
     */
    cleanup() {
        const processCount = this.runningProcesses.size;
        if (processCount > 0) {
            console.log(`🧹 [TERMINAL] Cleaning up ${processCount} running processes`);
        }
        for (const [pid, processInfo] of this.runningProcesses) {
            try {
                if (!processInfo.process.killed) {
                    processInfo.process.kill('SIGTERM');
                    // Force kill after 5 seconds
                    setTimeout(() => {
                        if (!processInfo.process.killed) {
                            processInfo.process.kill('SIGKILL');
                        }
                    }, 5000);
                }
            }
            catch (error) {
                console.warn(`⚠️ [TERMINAL] Failed to cleanup process ${pid}:`, error);
            }
        }
        this.runningProcesses.clear();
    }
}
exports.ExecuteCommandTool = ExecuteCommandTool;
