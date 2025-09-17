import { Router } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as os from 'os';

const execAsync = promisify(exec);

export function createGeminiRouter(): Router {
  const router = Router();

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
      const projectRoot = process.cwd();
      const mcpServerPath = path.join(projectRoot, 'dist-electron/electron/mcp-server/standalone.js');

      // Check if Gemini CLI is available, and generate installation commands if not
      let setupRequired = false;
      let installCommands: string[] = [];

      try {
        await execAsync('gemini --version');
      } catch (error) {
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
        } else {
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
      // Construct the Gemini CLI commands to setup and run with MCP server
      const mcpServerName = `agent-${agentId}`;
      const addServerCommand = `gemini mcp add ${mcpServerName} "node ${mcpServerPath} --agent-id ${agentId}"`;
      const geminiCommand = `${addServerCommand} && gemini`;

      // Different terminal commands based on platform
      let terminalCommand: string = '';

      if (process.platform === 'darwin') {
        // macOS: Use Terminal.app
        // Escape quotes for osascript - replace double quotes with escaped double quotes
        const escapedCommand = geminiCommand.replace(/"/g, '\\"');
        terminalCommand = `osascript -e 'tell application "Terminal" to do script "${escapedCommand}"' -e 'tell application "Terminal" to activate'`;
      } else if (process.platform === 'win32') {
        // Windows: Use cmd
        terminalCommand = `start cmd /k "${geminiCommand}"`;
      } else {
        // Linux: Try common terminal emulators
        const terminals = ['gnome-terminal', 'konsole', 'xterm'];
        let foundTerminal = false;

        for (const terminal of terminals) {
          try {
            await execAsync(`which ${terminal}`);
            terminalCommand = `${terminal} -e "${geminiCommand}"`;
            foundTerminal = true;
            break;
          } catch (error) {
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

      // Execute the terminal command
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

      } catch (execError) {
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

    } catch (error) {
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

    const projectRoot = process.cwd();
    const mcpServerPath = path.join(projectRoot, 'dist-electron/electron/mcp-server/standalone.js');
    const mcpServerName = `agent-${agentId}`;
    const addServerCommand = `gemini mcp add ${mcpServerName} "node ${mcpServerPath} --agent-id ${agentId}"`;
    const command = `${addServerCommand} && gemini`;

    // Check if setup is required
    let setupRequired = false;
    let installCommands: string[] = [];

    try {
      await execAsync('gemini --version');
    } catch (error) {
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
      } else {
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