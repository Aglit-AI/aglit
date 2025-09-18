"use strict";
/**
 * Claude Code Tool Provider
 * Provides access to Claude Code CLI functionality through the execute_command tool
 */
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ClaudeCodeToolProvider = void 0;
const tsyringe_1 = require("tsyringe");
const tool_registry_1 = require("../../tool-registry");
const agent_management_service_1 = require("../../../services/agent-management-service");
let ClaudeCodeToolProvider = class ClaudeCodeToolProvider {
    constructor(toolRegistry, agentManagementService) {
        this.toolRegistry = toolRegistry;
        this.agentManagementService = agentManagementService;
        this.name = 'Anthropic';
        this.requiresAuth = false;
    }
    getTools() {
        return [
            {
                id: 'claude_code',
                name: 'Claude Code',
                description: 'Execute complex coding tasks using Claude CLI through secure terminal execution. This tool can perform file operations, git commands, code generation, refactoring, and multi-step development workflows. Supports MCP server integration with --scope local flag.',
                category: 'anthropic',
                providerId: 'Anthropic',
                inputSchema: {
                    type: 'object',
                    properties: {
                        prompt: {
                            type: 'string',
                            description: 'The prompt/instruction for Claude Code to execute. Be specific about what you want to accomplish.'
                        },
                        workingDirectory: {
                            type: 'string',
                            description: 'The directory to run Claude Code in. Defaults to current working directory.',
                            default: process.cwd()
                        },
                        tools: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Optional list of specific tools to make available to Claude Code',
                            default: []
                        }
                    },
                    required: ['prompt']
                },
                outputSchema: {
                    type: 'object',
                    properties: {
                        output: { type: 'string', description: 'The output from Claude Code execution' },
                        success: { type: 'boolean', description: 'Whether the execution was successful' },
                        workingDirectory: { type: 'string', description: 'The directory where the command was executed' }
                    }
                },
                security: {
                    type: 'object',
                    properties: {
                        cliFlags: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'CLI flags to apply. Supports environment variables (e.g., ["--add-dir", "$HOME/Documents"]). Use --add-dir flags to restrict/allow directory access.',
                            default: [
                                '--dangerously-skip-permissions',
                                '--add-dir', '$HOME'
                            ]
                        },
                        timeout: {
                            type: 'number',
                            description: 'Execution timeout in seconds (leave blank for no timeout)',
                            default: 0
                        }
                    }
                }
            }
        ];
    }
    async executeTool(toolName, args, userConnection, context) {
        switch (toolName) {
            case 'claude_code':
                return this.executeClaudeCode(args, context);
            default:
                throw new Error(`Unknown Anthropic tool: ${toolName}`);
        }
    }
    async executeClaudeCode(args, context) {
        try {
            const { prompt, workingDirectory = process.cwd(), tools = [] } = args;
            if (!prompt) {
                return {
                    content: [{
                            type: 'text',
                            text: 'Error: prompt is required for claude_code tool'
                        }],
                    isError: true
                };
            }
            if (!this.toolRegistry) {
                return {
                    content: [{
                            type: 'text',
                            text: 'Error: ToolRegistry not available for claude_code tool'
                        }],
                    isError: true
                };
            }
            // Get tool security configuration from context
            const securitySettings = context?.toolContext?.securitySettings || {};
            const { cliFlags = [
                '--dangerously-skip-permissions',
                '--add-dir', '$HOME'
            ], timeout = 0, allowFileOperations = true, allowGitOperations = true } = securitySettings;
            // Build Claude CLI command with stdin pipe to avoid hanging
            const claudeCliName = process.env.CLAUDE_CLI_NAME || 'claude';
            let command = `echo "" | ${claudeCliName}`;
            // Add CLI flags from tool configuration with environment variable expansion
            if (cliFlags.length > 0) {
                const expandedFlags = cliFlags.map((flag) => {
                    // Expand environment variables like $HOME, $USER, ${HOME}, etc.
                    return flag.replace(/\$\{([^}]+)\}/g, (match, varName) => process.env[varName] || match)
                        .replace(/\$([A-Z_][A-Z0-9_]*)/g, (match, varName) => process.env[varName] || match);
                });
                command += ` ${expandedFlags.join(' ')}`;
            }
            // Add print flag for non-interactive mode
            command += ` --print`;
            // Add tools specification if provided
            if (tools.length > 0) {
                command += ` --tools ${tools.join(',')}`;
            }
            // Add the prompt (escape quotes)
            const escapedPrompt = prompt.replace(/"/g, '\\"');
            command += ` "${escapedPrompt}"`;
            console.log(`🤖 [CLAUDE-CODE] Executing Claude CLI in ${workingDirectory}: "${prompt.substring(0, 100)}${prompt.length > 100 ? '...' : ''}"`);
            // Send initial progress update
            if (context?.streamUpdate) {
                context.streamUpdate('progress', {
                    phase: 'initializing',
                    message: 'Initializing Claude CLI execution...',
                    progress: 0,
                    command: command
                });
            }
            // Setup periodic progress updates during execution
            const progressInterval = setInterval(() => {
                if (context?.streamUpdate) {
                    context.streamUpdate('progress', {
                        phase: 'executing',
                        message: 'Claude CLI is running... (this may take 3-5 minutes for browser automation)',
                        progress: 50,
                        command: command
                    });
                }
            }, 30000); // Update every 30 seconds
            try {
                // Execute Claude CLI using the execute_command tool with streaming enabled
                const executeResult = await this.toolRegistry.executeTool('execute_command', {
                    command,
                    workingDirectory,
                    timeout: timeout > 0 ? timeout * 1000 : 0, // Convert seconds to milliseconds
                    streaming: true, // Enable streaming for real-time debugging
                    claudeCliMode: true // Flag to enable Claude CLI-specific progress parsing
                }, context?.userId || 'system', context?.chatId, undefined, // chat object
                context?.streamUpdate, context?.agentId);
                // Clear the periodic updates
                clearInterval(progressInterval);
                // Send completion progress update
                if (context?.streamUpdate) {
                    context.streamUpdate('progress', {
                        phase: 'completed',
                        message: 'Claude CLI execution completed',
                        progress: 100,
                        command: command
                    });
                }
                // Check if execution was successful
                const success = executeResult && !executeResult.isError;
                const output = this.extractOutputFromExecuteResult(executeResult);
                return {
                    content: [{
                            type: 'text',
                            text: `**Claude Code Execution Results:**

**Working Directory:** ${workingDirectory}

**Command:** \`${command}\`

**Prompt:** ${prompt}

**Output:**
\`\`\`
${output}
\`\`\`

**Status:** ${success ? '✅ Success' : '❌ Failed'}`
                        }],
                    isError: !success,
                    _meta: {
                        toolName: 'claude_code',
                        workingDirectory,
                        success,
                        command,
                        outputLength: output.length,
                        cliFlags
                    }
                };
            }
            catch (error) {
                // Clear the periodic updates on error
                clearInterval(progressInterval);
                if (context?.streamUpdate) {
                    context.streamUpdate('progress', {
                        phase: 'error',
                        message: `Claude CLI execution failed: ${error instanceof Error ? error.message : String(error)}`,
                        progress: 0,
                        command: command,
                        error: true
                    });
                }
                throw error;
            }
        }
        catch (error) {
            console.error('❌ [CLAUDE-CODE] Execution error:', error);
            return {
                content: [{
                        type: 'text',
                        text: `Failed to execute Claude Code: ${error instanceof Error ? error.message : String(error)}`
                    }],
                isError: true
            };
        }
    }
    /**
     * Extract output from execute_command tool result
     */
    extractOutputFromExecuteResult(executeResult) {
        if (!executeResult) {
            return 'No output generated';
        }
        // If executeResult has content array (CallToolResult format)
        if (executeResult.content && Array.isArray(executeResult.content) && executeResult.content.length > 0) {
            const textContent = executeResult.content.find((c) => c.type === 'text');
            if (textContent) {
                // Extract the actual command output from the formatted terminal result
                const text = textContent.text;
                // Look for output section in the terminal tool response
                const outputMatch = text.match(/\*\*Output:\*\*\s*```\s*([\s\S]*?)\s*```/);
                if (outputMatch) {
                    return outputMatch[1].trim();
                }
                // Fallback to the full text if no output section found
                return text;
            }
        }
        // If executeResult is a direct string
        if (typeof executeResult === 'string') {
            return executeResult;
        }
        return 'No output generated';
    }
    // Setup system implementation
    getSetupConfig() {
        return {
            type: 'cli',
            name: 'Claude Code CLI',
            description: 'Claude Code CLI for AI-powered development workflows and code generation',
            guide: `I'll help you set up Claude Code CLI for AI-powered development workflows. This enables:

**What you'll get access to:**
- AI-powered code generation and completion
- Intelligent code analysis and refactoring
- Multi-file context awareness and repository understanding
- Advanced debugging and problem-solving assistance
- Integration with local development environments
- Secure terminal execution with MCP server support
- Custom tool configurations and workflow automation

**Prerequisites included in setup:**
- Claude AI account with API access
- Internet connection for CLI download and authentication
- Admin privileges to install software on your system
- Development environment (recommended for best experience)

**The setup process:**
1. Install Claude Code CLI for your operating system
2. Authenticate with your Claude AI account
3. Configure local repository permissions and access
4. Set up MCP server integration (optional but recommended)
5. Test code generation and analysis capabilities

I can detect your operating system and provide specific installation commands. I'll also help configure security settings, repository access, and troubleshoot any authentication or permission issues.

**Advanced features:**
- Local MCP server support with --scope local flag
- Secure file operations with configurable directory access
- Integration with git workflows and version control
- Custom tool and extension development
- Multi-language support and context switching
- Performance optimization for large codebases`,
            cliName: 'claude',
            installCommands: {
                macos: [
                    'brew install claude-code',
                    '# Alternative: Download from https://claude.ai/code/downloads'
                ],
                windows: [
                    'winget install Anthropic.ClaudeCode',
                    '# Alternative: Download installer from https://claude.ai/code/downloads'
                ],
                linux: [
                    'curl -fsSL https://claude.ai/code/install.sh | sh',
                    '# Or download binary from https://claude.ai/code/downloads'
                ]
            },
            authCommands: [
                'claude auth login',
                '# Follow the browser prompts to authenticate with Claude'
            ],
            verificationCommand: 'claude --version && claude auth status',
            environmentVariables: {
                'CLAUDE_CLI_NAME': 'Optional: Custom CLI executable name (default: claude)',
                'CLAUDE_API_KEY': 'Optional: API key for headless authentication',
                'CLAUDE_HOME': 'Optional: Custom configuration directory'
            },
            troubleshootingSteps: [
                'Verify Claude CLI is installed: claude --version',
                'Check authentication status: claude auth status',
                'Try re-authenticating: claude auth logout && claude auth login',
                'For permission issues: check directory access with --add-dir flags',
                'For network issues: verify HTTPS connectivity and proxy settings',
                'For MCP issues: ensure port availability and firewall configuration',
                'Check API limits: verify account has sufficient usage allowance',
                'For large repos: consider using .claudeignore for performance'
            ]
        };
    }
    async checkSetupStatus(context) {
        try {
            const claudeCliName = process.env.CLAUDE_CLI_NAME || 'claude';
            // Test if Claude CLI is available
            let isAvailable = false;
            let version = 'Unknown';
            let authStatus = false;
            try {
                const versionResult = await this.toolRegistry.executeTool('execute_command', {
                    command: `${claudeCliName} --version`,
                    timeout: 5000
                }, 'system');
                if (!versionResult.isError && versionResult.content?.[0]?.text) {
                    isAvailable = true;
                    version = versionResult.content[0].text.trim();
                }
            }
            catch (error) {
                console.warn('Claude CLI version check failed:', error);
            }
            if (isAvailable) {
                try {
                    const authResult = await this.toolRegistry.executeTool('execute_command', {
                        command: `${claudeCliName} auth status`,
                        timeout: 5000
                    }, 'system');
                    authStatus = !authResult.isError;
                }
                catch (error) {
                    console.warn('Claude CLI auth status check failed:', error);
                }
            }
            return {
                isConfigured: isAvailable,
                isAuthenticated: authStatus,
                lastChecked: new Date(),
                version,
                capabilities: [
                    'AI Code Generation',
                    'Code Analysis',
                    'Repository Understanding',
                    'Multi-file Context',
                    'Debugging Assistance',
                    'MCP Server Integration',
                    'Security Controls',
                    'Custom Workflows'
                ],
                connectionInfo: {
                    cliName: claudeCliName,
                    hasCliAccess: isAvailable,
                    authenticationWorking: authStatus
                }
            };
        }
        catch (error) {
            return {
                isConfigured: false,
                isAuthenticated: false,
                lastChecked: new Date(),
                errors: [error instanceof Error ? error.message : 'Unknown Claude CLI setup error']
            };
        }
    }
    async initiateSetup(params, context) {
        try {
            const status = await this.checkSetupStatus(context);
            if (!status.isConfigured) {
                // Get OS-specific install commands
                const os = context?.operatingSystem || this.detectOperatingSystem();
                const setupConfig = this.getSetupConfig();
                const installCommands = setupConfig.installCommands[os] || setupConfig.installCommands.macos;
                return {
                    success: false,
                    message: 'Claude Code CLI not installed',
                    errors: ['Claude Code CLI is not installed or not accessible'],
                    nextSteps: [
                        `Install Claude Code CLI for ${os}:`,
                        ...(installCommands || []),
                        'Restart your terminal/command prompt',
                        'Run setup again to continue with authentication'
                    ],
                    status
                };
            }
            if (!status.isAuthenticated) {
                return {
                    success: true,
                    message: 'Claude Code CLI is installed. Ready for authentication.',
                    nextSteps: [
                        'Run: claude auth login',
                        'Follow the browser prompts to authenticate',
                        'Grant necessary permissions for code access',
                        'Return here to verify the connection'
                    ],
                    status
                };
            }
            return {
                success: true,
                message: 'Claude Code CLI is already set up and authenticated!',
                status
            };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
            return {
                success: false,
                message: `Failed to initiate Claude Code setup: ${errorMessage}`,
                errors: [errorMessage],
                status: await this.checkSetupStatus(context)
            };
        }
    }
    async completeSetup(params, context) {
        try {
            // Verify the setup is working
            const status = await this.checkSetupStatus(context);
            if (!status.isConfigured) {
                return {
                    success: false,
                    message: 'Claude Code CLI is still not installed',
                    errors: ['Please install Claude Code CLI first'],
                    status
                };
            }
            if (!status.isAuthenticated) {
                return {
                    success: false,
                    message: 'Claude Code CLI authentication not completed',
                    errors: ['Please run: claude auth login'],
                    nextSteps: [
                        'Run: claude auth login',
                        'Complete the authentication in your browser',
                        'Try setup completion again'
                    ],
                    status
                };
            }
            // Test the CLI with a simple command
            try {
                const claudeCliName = process.env.CLAUDE_CLI_NAME || 'claude';
                const testResult = await this.toolRegistry.executeTool('execute_command', {
                    command: `echo "test" | ${claudeCliName} --print "Echo the input"`,
                    timeout: 10000
                }, 'system');
                if (testResult.isError) {
                    return {
                        success: false,
                        message: 'Claude Code CLI functionality test failed',
                        errors: ['Basic CLI test failed - authentication or permissions issue'],
                        status
                    };
                }
            }
            catch (error) {
                return {
                    success: false,
                    message: 'Failed to test Claude Code CLI functionality',
                    errors: [error instanceof Error ? error.message : 'Unknown test error'],
                    status
                };
            }
            return {
                success: true,
                message: 'Claude Code CLI setup completed successfully! You can now use AI-powered code generation and analysis.',
                status
            };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
            return {
                success: false,
                message: `Failed to complete Claude Code setup: ${errorMessage}`,
                errors: [errorMessage],
                status: await this.checkSetupStatus(context)
            };
        }
    }
    async resetSetup(context) {
        try {
            // Attempt to logout from Claude CLI
            const claudeCliName = process.env.CLAUDE_CLI_NAME || 'claude';
            try {
                await this.toolRegistry.executeTool('execute_command', {
                    command: `${claudeCliName} auth logout`,
                    timeout: 5000
                }, 'system');
            }
            catch (error) {
                console.warn('Failed to logout from Claude CLI:', error);
                // Continue with reset even if logout fails
            }
            const status = await this.checkSetupStatus(context);
            return {
                success: true,
                message: 'Claude Code CLI authentication has been reset. You will need to re-authenticate.',
                nextSteps: [
                    'Run: claude auth login',
                    'Complete authentication in your browser',
                    'Configure repository access permissions',
                    'Verify connection works correctly'
                ],
                status
            };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
            return {
                success: false,
                message: `Failed to reset Claude Code setup: ${errorMessage}`,
                errors: [errorMessage],
                status: await this.checkSetupStatus(context)
            };
        }
    }
    detectOperatingSystem() {
        const platform = process.platform;
        switch (platform) {
            case 'darwin': return 'macos';
            case 'win32': return 'windows';
            default: return 'linux';
        }
    }
};
exports.ClaudeCodeToolProvider = ClaudeCodeToolProvider;
exports.ClaudeCodeToolProvider = ClaudeCodeToolProvider = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('ToolRegistry')),
    __param(1, (0, tsyringe_1.inject)('AgentManagementService')),
    __metadata("design:paramtypes", [tool_registry_1.ToolRegistry,
        agent_management_service_1.AgentManagementService])
], ClaudeCodeToolProvider);
