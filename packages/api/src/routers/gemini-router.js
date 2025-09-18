"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.createGeminiRouter = createGeminiRouter;
const express_1 = require("express");
const child_process_1 = require("child_process");
const util_1 = require("util");
const path = __importStar(require("path"));
const types_1 = require("@aglit-ai/types");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
function createGeminiRouter() {
    const router = (0, express_1.Router)();
    /**
     * Start Gemini CLI with MCP server for the specified agent
     */
    router.post('/start-gemini/:agentId', async (req, res) => {
        try {
            const { agentId } = req.params;
            if (!agentId) {
                return res.status(400).json({
                    success: false,
                    error: 'Agent ID is required'
                });
            }
            console.log(`🚀 [Gemini Router] Starting Gemini CLI with MCP server for agent: ${agentId}`);
            // Path to the MCP standalone server
            const mcpServerPath = types_1.PathManager.getMCPStandalonePath();
            // Check if Gemini CLI is available, and generate installation commands if not
            let setupRequired = false;
            let installCommands = [];
            try {
                await execAsync('gemini --version');
            }
            catch (error) {
                setupRequired = true;
                // Create installation commands based on platform
                if (process.platform === 'win32') {
                    installCommands = [
                        '# Install Node.js and npm if not available',
                        'winget install OpenJS.NodeJS',
                        '# Install Gemini CLI globally',
                        'npm install -g @google-ai/generative-ai-cli',
                        '# Set GEMINI_API_KEY (replace YOUR_API_KEY with actual key)',
                        'setx GEMINI_API_KEY "YOUR_API_KEY"'
                    ];
                }
                else {
                    installCommands = [
                        '# Install Node Version Manager (nvm) if not available',
                        'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash',
                        '# Restart terminal or run:',
                        'source ~/.bashrc',
                        '# Install latest Node.js',
                        'nvm install node',
                        'nvm use node',
                        '# Install Gemini CLI globally',
                        'npm install -g @google-ai/generative-ai-cli',
                        '# Set GEMINI_API_KEY (replace YOUR_API_KEY with actual key)',
                        'export GEMINI_API_KEY="YOUR_API_KEY"',
                        '# Add to your shell profile (~/.bashrc, ~/.zshrc, etc.) for persistence:',
                        'echo "export GEMINI_API_KEY=\"YOUR_API_KEY\"" >> ~/.bashrc'
                    ];
                }
            }
            // Construct the Gemini CLI command with MCP server
            // Use the new MCP server naming and isolation approach
            const mcpServerName = `aglit-${agentId}`;
            // Check if MCP server is configured
            let serverConfigured = false;
            try {
                const { stdout } = await execAsync('gemini mcp list');
                serverConfigured = stdout.includes(mcpServerName);
            }
            catch (error) {
                console.warn('Failed to check MCP server status:', error);
            }
            // If not configured, configure it first (with cleanup)
            if (!serverConfigured) {
                try {
                    const configResponse = await fetch(`http://localhost:8081/gemini/mcp-configure/${agentId}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ cleanupOthers: true })
                    });
                    if (!configResponse.ok) {
                        const configError = await configResponse.json();
                        throw new Error(`Failed to configure MCP server: ${configError.error || 'Unknown error'}`);
                    }
                }
                catch (configError) {
                    console.error('Failed to configure MCP server:', configError);
                    return res.json({
                        success: false,
                        error: 'Failed to configure MCP server before starting',
                        fallbackInstructions: {
                            message: 'Please configure the MCP server first using the Configure button.',
                            command: 'Configure the agent first, then try starting again.',
                            steps: ['1. Click Configure Gemini button', '2. Wait for configuration to complete', '3. Try Start Gemini again']
                        }
                    });
                }
            }
            // Get the full path to gemini to ensure it works in new Terminal windows
            let geminiPath = 'gemini';
            try {
                const { stdout } = await execAsync('which gemini');
                geminiPath = stdout.trim();
            }
            catch (error) {
                console.warn('Could not determine gemini path, using fallback');
            }
            // Launch Gemini with isolation (only this agent's tools)
            const geminiCommand = `"${geminiPath}" --allowed-mcp-server-names ${mcpServerName}`;
            // Different terminal commands based on platform
            let terminalCommand = null;
            if (process.platform === 'darwin') {
                // macOS: Use Terminal.app
                // Escape quotes for osascript - replace double quotes with escaped double quotes
                const escapedCommand = geminiCommand.replace(/"/g, '\\"');
                terminalCommand = `osascript -e 'tell application "Terminal" to do script "${escapedCommand}"' -e 'tell application "Terminal" to activate'`;
            }
            else if (process.platform === 'win32') {
                // Windows: Use cmd
                terminalCommand = `start cmd /k "${geminiCommand}"`;
            }
            else {
                // Linux: Try common terminal emulators
                const terminals = ['gnome-terminal', 'konsole', 'xterm'];
                let foundTerminal = false;
                for (const terminal of terminals) {
                    try {
                        await execAsync(`which ${terminal}`);
                        terminalCommand = `${terminal} -e "${geminiCommand}"`;
                        foundTerminal = true;
                        break;
                    }
                    catch (error) {
                        // Terminal not found, try next one
                        continue;
                    }
                }
                if (!foundTerminal) {
                    const instructions = setupRequired ? {
                        message: 'Gemini CLI setup required. Please run these commands in your terminal:',
                        installCommands: installCommands,
                        command: geminiCommand,
                        steps: [
                            '1. Run the installation commands above first',
                            '2. Restart your terminal or reload your shell profile',
                            '3. Run the Gemini command above',
                            '4. Gemini CLI will start with your agent\'s tools available'
                        ]
                    } : {
                        message: 'Please run this command manually in your terminal:',
                        command: geminiCommand,
                        steps: [
                            '1. Open your terminal application',
                            '2. Copy and paste the command above',
                            '3. Press Enter to start Gemini CLI with MCP server'
                        ]
                    };
                    return res.json({
                        success: false,
                        error: 'No compatible terminal emulator found',
                        fallbackInstructions: instructions,
                        agentId,
                        setupRequired
                    });
                }
            }
            // Execute the terminal command only if we have one
            if (!terminalCommand) {
                return res.json({
                    success: false,
                    error: 'No terminal command could be generated for this platform',
                    agentId
                });
            }
            console.log(`🖥️ [Gemini Router] Executing terminal command: ${terminalCommand}`);
            try {
                await execAsync(terminalCommand);
                res.json({
                    success: true,
                    message: `Gemini CLI launched successfully for agent ${agentId}`,
                    agentId,
                    command: geminiCommand,
                    platform: process.platform
                });
                console.log(`✅ [Gemini Router] Successfully launched Gemini CLI for agent: ${agentId}`);
            }
            catch (execError) {
                console.error(`❌ [Gemini Router] Failed to launch terminal:`, execError);
                const instructions = setupRequired ? {
                    message: 'Gemini CLI setup required. Please run these commands in your terminal:',
                    installCommands: installCommands,
                    command: geminiCommand,
                    steps: [
                        '1. Run the installation commands above first',
                        '2. Restart your terminal or reload your shell profile',
                        '3. Run the Gemini command above',
                        '4. Gemini CLI will start with your agent\'s tools available'
                    ]
                } : {
                    message: 'Please run this command manually in your terminal:',
                    command: geminiCommand,
                    steps: [
                        '1. Open your terminal application',
                        '2. Copy and paste the command above',
                        '3. Press Enter to start Gemini CLI with MCP server'
                    ]
                };
                // Provide fallback instructions with success status (not an error - just different workflow)
                res.json({
                    success: false, // Terminal launch failed, but we provide instructions
                    error: 'Failed to launch terminal automatically',
                    fallbackInstructions: instructions,
                    agentId,
                    setupRequired
                });
            }
        }
        catch (error) {
            console.error('❌ [Gemini Router] Error in start-gemini route:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error occurred',
                agentId: req.params.agentId
            });
        }
    });
    /**
     * Get Gemini setup instructions for manual configuration
     */
    router.get('/instructions/:agentId', async (req, res) => {
        const { agentId } = req.params;
        if (!agentId) {
            return res.status(400).json({
                success: false,
                error: 'Agent ID is required'
            });
        }
        const mcpServerPath = types_1.PathManager.getMCPStandalonePath();
        const mcpServerName = `agent-${agentId}`;
        const addServerCommand = `gemini mcp add ${mcpServerName} "node ${mcpServerPath} --agent-id ${agentId}"`;
        const command = `${addServerCommand} && gemini`;
        // Check if setup is required
        let setupRequired = false;
        let installCommands = [];
        try {
            await execAsync('gemini --version');
        }
        catch (error) {
            setupRequired = true;
            if (process.platform === 'win32') {
                installCommands = [
                    '# Install Node.js and npm if not available',
                    'winget install OpenJS.NodeJS',
                    '# Install Gemini CLI globally',
                    'npm install -g @google-ai/generative-ai-cli',
                    '# Set GEMINI_API_KEY (replace YOUR_API_KEY with actual key)',
                    'setx GEMINI_API_KEY "YOUR_API_KEY"'
                ];
            }
            else {
                installCommands = [
                    '# Install Node Version Manager (nvm) if not available',
                    'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash',
                    '# Restart terminal or run:',
                    'source ~/.bashrc',
                    '# Install latest Node.js',
                    'nvm install node',
                    'nvm use node',
                    '# Install Gemini CLI globally',
                    'npm install -g @google-ai/generative-ai-cli',
                    '# Set GEMINI_API_KEY (replace YOUR_API_KEY with actual key)',
                    'export GEMINI_API_KEY="YOUR_API_KEY"',
                    '# Add to your shell profile (~/.bashrc, ~/.zshrc, etc.) for persistence:',
                    'echo "export GEMINI_API_KEY=\"YOUR_API_KEY\"" >> ~/.bashrc'
                ];
            }
        }
        const instructions = {
            title: `Gemini CLI Setup for Agent: ${agentId}`,
            description: setupRequired ? 'Gemini CLI installation and setup required' : 'Manual setup instructions for Gemini CLI with MCP server',
            setupRequired,
            installCommands: setupRequired ? installCommands : undefined,
            prerequisites: setupRequired ? [
                'Follow the installation commands below',
                'Ensure your GEMINI_API_KEY environment variable is set'
            ] : [
                'Install Gemini CLI: npm install -g @google-ai/generative-ai-cli',
                'Ensure your GEMINI_API_KEY environment variable is set'
            ],
            command,
            steps: setupRequired ? [
                '1. Run the installation commands above first',
                '2. Restart your terminal or reload your shell profile',
                '3. Copy and paste the Gemini command above',
                '4. Gemini CLI will start with your agent\'s tools available'
            ] : [
                '1. Open your terminal application',
                '2. Copy the command above',
                '3. Paste and run it in your terminal',
                '4. Gemini CLI will start with your agent\'s tools available'
            ],
            platform: process.platform,
            troubleshooting: [
                'If command not found: Follow installation steps above',
                'If API key error: Set GEMINI_API_KEY environment variable',
                'If MCP server error: Ensure the enterprise desktop app is running'
            ]
        };
        res.json({
            success: true,
            agentId,
            instructions
        });
    });
    /**
     * Check MCP configuration status for an agent
     */
    router.get('/mcp-status/:agentId', async (req, res) => {
        try {
            const { agentId } = req.params;
            const mcpServerName = `aglit-${agentId}`;
            // Check if Gemini CLI is available
            let geminiAvailable = false;
            try {
                await execAsync('gemini --version');
                geminiAvailable = true;
            }
            catch (error) {
                // Gemini not available
            }
            if (!geminiAvailable) {
                return res.json({
                    success: true,
                    configured: false,
                    available: false,
                    reason: 'Gemini CLI not installed'
                });
            }
            // List current MCP servers
            let mcpServers = [];
            let agentConfigured = false;
            try {
                const { stdout } = await execAsync('gemini mcp list');
                // Parse the output to check if our agent is configured
                agentConfigured = stdout.includes(mcpServerName);
                // Count total configured servers (strip ANSI color codes)
                const lines = stdout.split('\n').filter(line => line.trim() && !line.includes('Configured MCP servers:'));
                mcpServers = lines.map(line => {
                    // Remove ANSI color codes first
                    const cleanLine = line.replace(/\x1B\[[0-9;]*m/g, '');
                    const match = cleanLine.match(/^[\s\S]*?([^:]+):/);
                    return match ? match[1].trim() : null;
                }).filter(Boolean);
            }
            catch (error) {
                // Error listing servers
            }
            res.json({
                success: true,
                configured: agentConfigured,
                available: geminiAvailable,
                serverName: mcpServerName,
                totalServers: mcpServers.length,
                otherServers: mcpServers.filter(name => name !== mcpServerName)
            });
        }
        catch (error) {
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error occurred'
            });
        }
    });
    /**
     * Configure MCP agent (add and cleanup others)
     */
    router.post('/mcp-configure/:agentId', async (req, res) => {
        try {
            const { agentId } = req.params;
            const { cleanupOthers = true } = req.body;
            const mcpServerName = `aglit-${agentId}`;
            const projectRoot = process.cwd();
            const mcpServerPath = path.join(projectRoot, 'scripts/mcp-server-wrapper.sh');
            // Check if Gemini CLI is available
            try {
                await execAsync('gemini --version');
            }
            catch (error) {
                return res.status(400).json({
                    success: false,
                    error: 'Gemini CLI not installed',
                    installInstructions: 'Run: npm install -g @google-ai/generative-ai-cli'
                });
            }
            let removedServers = [];
            // Remove other MCP servers if requested
            if (cleanupOthers) {
                try {
                    const { stdout } = await execAsync('gemini mcp list');
                    const lines = stdout.split('\n').filter(line => line.trim() && !line.includes('Configured MCP servers:'));
                    for (const line of lines) {
                        // Remove ANSI color codes first
                        const cleanLine = line.replace(/\x1B\[[0-9;]*m/g, '');
                        const match = cleanLine.match(/^[\s\S]*?([^:]+):/);
                        if (match) {
                            const serverName = match[1].trim();
                            if (serverName !== mcpServerName) {
                                try {
                                    await execAsync(`gemini mcp remove "${serverName}"`);
                                    removedServers.push(serverName);
                                }
                                catch (removeError) {
                                    console.warn(`Failed to remove MCP server ${serverName}:`, removeError);
                                }
                            }
                        }
                    }
                }
                catch (listError) {
                    console.warn('Failed to list existing MCP servers:', listError);
                }
            }
            // Add our MCP server
            const addCommand = `gemini mcp add "${mcpServerName}" "${mcpServerPath}" "--agent-id" "${agentId}"`;
            try {
                await execAsync(addCommand);
                res.json({
                    success: true,
                    message: `MCP server configured for agent ${agentId}`,
                    serverName: mcpServerName,
                    removedServers,
                    isolationCommand: `gemini --allowed-mcp-server-names ${mcpServerName}`
                });
            }
            catch (addError) {
                res.status(500).json({
                    success: false,
                    error: `Failed to add MCP server: ${addError instanceof Error ? addError.message : addError}`,
                    removedServers // Still report what we cleaned up
                });
            }
        }
        catch (error) {
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error occurred'
            });
        }
    });
    /**
     * Remove MCP agent configuration
     */
    router.delete('/mcp-configure/:agentId', async (req, res) => {
        try {
            const { agentId } = req.params;
            const mcpServerName = `aglit-${agentId}`;
            // Check if Gemini CLI is available
            try {
                await execAsync('gemini --version');
            }
            catch (error) {
                return res.status(400).json({
                    success: false,
                    error: 'Gemini CLI not installed'
                });
            }
            // Remove the MCP server
            try {
                await execAsync(`gemini mcp remove "${mcpServerName}"`);
                res.json({
                    success: true,
                    message: `MCP server removed for agent ${agentId}`,
                    serverName: mcpServerName
                });
            }
            catch (removeError) {
                res.status(500).json({
                    success: false,
                    error: `Failed to remove MCP server: ${removeError instanceof Error ? removeError.message : removeError}`
                });
            }
        }
        catch (error) {
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error occurred'
            });
        }
    });
    /**
     * Health check for Gemini router
     */
    router.get('/health', (req, res) => {
        res.json({
            success: true,
            service: 'gemini-router',
            timestamp: new Date().toISOString(),
            platform: process.platform
        });
    });
    return router;
}
