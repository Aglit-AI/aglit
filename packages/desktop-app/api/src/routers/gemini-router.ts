import { Router } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';
import { container } from 'tsyringe';
import { PathManager } from '../utils/path-manager';
import { DesktopService } from '../services/core/desktop-automation-service';

const execAsync = promisify(exec);

const resolveRuntimeNodeExecutable = (): string => {
  return process.platform === 'win32'
    ? PathManager.getNodeExecutablePathShort()
    : PathManager.getNodeExecutablePath();
};

function shellQuote(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

function getBundledGeminiCommandPrefix(): string {
  const nodePath = resolveRuntimeNodeExecutable();
  const geminiCliPath = PathManager.getGeminiCliPath();
  return `${shellQuote(nodePath)} ${shellQuote(geminiCliPath)}`;
}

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
          error: 'Agent ID is required',
        });
      }

      console.log(`🚀 [Gemini Router] Starting Gemini CLI with MCP server for agent: ${agentId}`);

      let geminiCommandPrefix = '';
      try {
        geminiCommandPrefix = getBundledGeminiCommandPrefix();
        await execAsync(`${geminiCommandPrefix} --version`);
      } catch {
        return res.json({
          success: false,
          error: 'Bundled Gemini CLI is unavailable',
          fallbackInstructions: {
            message:
              'Bundled Gemini CLI is unavailable in this build. Reinstall or update the desktop app.',
            steps: [
              '1. Reinstall or update Aglit AI Desktop',
              '2. Reopen the app',
              '3. Try Start Gemini again',
            ],
          },
          agentId,
        });
      }

      // Construct the Gemini CLI command with MCP server
      // Use the new MCP server naming and isolation approach
      const mcpServerName = `aglit-${agentId}`;

      // Check if MCP server is configured
      let serverConfigured = false;
      try {
        const { stdout } = await execAsync(`${geminiCommandPrefix} mcp list --scope user`);
        serverConfigured = stdout.includes(mcpServerName);
      } catch (error) {
        console.warn('Failed to check MCP server status:', error);
      }

      // If not configured, configure it first (with cleanup)
      if (!serverConfigured) {
        try {
          const configResponse = await fetch(
            `http://localhost:8081/gemini/mcp-configure/${agentId}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ cleanupOthers: true }),
            }
          );

          if (!configResponse.ok) {
            const configError = await configResponse.json();
            throw new Error(
              `Failed to configure MCP server: ${configError.error || 'Unknown error'}`
            );
          }
        } catch (configError) {
          console.error('Failed to configure MCP server:', configError);
          return res.json({
            success: false,
            error: 'Failed to configure MCP server before starting',
            fallbackInstructions: {
              message: 'Please configure the MCP server first using the Configure button.',
              command: 'Configure the agent first, then try starting again.',
              steps: [
                '1. Click Configure Gemini button',
                '2. Wait for configuration to complete',
                '3. Try Start Gemini again',
              ],
            },
          });
        }
      }

      // Launch Gemini with isolation (only this agent's tools)
      const geminiCommand = `${geminiCommandPrefix} --allowed-mcp-server-names ${mcpServerName}`;

      console.log(`🖥️ [Gemini Router] Executing terminal command: ${geminiCommand}`);

      try {
        const desktopService = container.resolve(DesktopService);
        await desktopService.openTerminalWindow({ initialCommand: geminiCommand });

        res.json({
          success: true,
          message: `Gemini CLI launched successfully for agent ${agentId}`,
          agentId,
          command: geminiCommand,
          platform: process.platform,
        });

        console.log(`✅ [Gemini Router] Successfully launched Gemini CLI for agent: ${agentId}`);
      } catch (execError) {
        console.error(`❌ [Gemini Router] Failed to launch terminal:`, execError);

        const instructions = {
          message: 'Please run this command manually in your terminal:',
          command: geminiCommand,
          steps: [
            '1. Open your terminal application',
            '2. Copy and paste the command above',
            '3. Press Enter to start Gemini CLI with MCP server',
          ],
        };

        // Provide fallback instructions with success status (not an error - just different workflow)
        res.json({
          success: false, // Terminal launch failed, but we provide instructions
          error: 'Failed to launch terminal automatically',
          fallbackInstructions: instructions,
          agentId,
          setupRequired: false,
        });
      }
    } catch (error) {
      console.error('❌ [Gemini Router] Error in start-gemini route:', error);

      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
        agentId: req.params.agentId,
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
        error: 'Agent ID is required',
      });
    }

    const mcpServerName = `agent-${agentId}`;
    let geminiCommandPrefix = '';
    let setupRequired = false;
    let command = '';

    try {
      const nodePath = resolveRuntimeNodeExecutable();
      const mcpServerPath = PathManager.getMCPStandalonePath();
      geminiCommandPrefix = getBundledGeminiCommandPrefix();
      const addServerCommand = `${geminiCommandPrefix} mcp add --scope user ${mcpServerName} ${shellQuote(nodePath)} -- ${shellQuote(mcpServerPath)} --agent-id ${shellQuote(agentId)}`;
      command = `${addServerCommand} && ${geminiCommandPrefix}`;
      await execAsync(`${geminiCommandPrefix} --version`);
    } catch {
      setupRequired = true;
    }

    const instructions = {
      title: `Gemini CLI Setup for Agent: ${agentId}`,
      description: setupRequired
        ? 'Bundled Gemini CLI unavailable in this build'
        : 'Manual setup instructions for Gemini CLI with MCP server',
      setupRequired,
      prerequisites: setupRequired
        ? ['Reinstall or update Aglit AI Desktop to restore bundled Gemini CLI']
        : ['Ensure your GEMINI_API_KEY environment variable is set'],
      command,
      steps: setupRequired
        ? [
            '1. Reinstall or update Aglit AI Desktop',
            '2. Reopen the app',
            '3. Open this page again',
          ]
        : [
            '1. Open your terminal application',
            '2. Copy the command above',
            '3. Paste and run it in your terminal',
            "4. Gemini CLI will start with your agent's tools available",
          ],
      platform: process.platform,
      troubleshooting: [
        'If bundled CLI is missing: reinstall/update the desktop app',
        'If API key error: Set GEMINI_API_KEY environment variable',
        'If MCP server error: Ensure the enterprise desktop app is running',
      ],
    };

    res.json({
      success: true,
      agentId,
      instructions,
    });
  });

  /**
   * Check MCP configuration status for an agent
   */
  router.get('/mcp-status/:agentId', async (req, res) => {
    try {
      const { agentId } = req.params;
      const mcpServerName = `aglit-${agentId}`;

      let geminiCommandPrefix = '';
      let geminiAvailable = false;
      try {
        geminiCommandPrefix = getBundledGeminiCommandPrefix();
        await execAsync(`${geminiCommandPrefix} --version`);
        geminiAvailable = true;
      } catch {
        // Bundled Gemini CLI unavailable
      }

      if (!geminiAvailable) {
        return res.json({
          success: true,
          configured: false,
          available: false,
          reason: 'Bundled Gemini CLI unavailable',
        });
      }

      // List current MCP servers
      let mcpServers: any[] = [];
      let agentConfigured = false;

      try {
        const { stdout } = await execAsync(`${geminiCommandPrefix} mcp list --scope user`);
        // Parse the output to check if our agent is configured
        agentConfigured = stdout.includes(mcpServerName);

        // Count total configured servers (strip ANSI color codes)
        const lines = stdout
          .split('\n')
          .filter(line => line.trim() && !line.includes('Configured MCP servers:'));
        mcpServers = lines
          .map(line => {
            // Remove ANSI color codes first
            const cleanLine = line.replace(/\x1B\[[0-9;]*m/g, '');
            const match = cleanLine.match(/^[\s\S]*?([^:]+):/);
            return match ? match[1].trim() : null;
          })
          .filter(Boolean);
      } catch (error) {
        // Error listing servers
      }

      res.json({
        success: true,
        configured: agentConfigured,
        available: geminiAvailable,
        serverName: mcpServerName,
        totalServers: mcpServers.length,
        otherServers: mcpServers.filter(name => name !== mcpServerName),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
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
      const nodePath = resolveRuntimeNodeExecutable();
      const mcpServerPath = PathManager.getMCPStandalonePath();
      const geminiCommandPrefix = getBundledGeminiCommandPrefix();

      // Check if Gemini CLI is available
      try {
        await execAsync(`${geminiCommandPrefix} --version`);
      } catch {
        return res.status(400).json({
          success: false,
          error: 'Bundled Gemini CLI unavailable',
          installInstructions: 'Reinstall or update Aglit AI Desktop.',
        });
      }

      const removedServers: string[] = [];

      // Remove other MCP servers if requested
      if (cleanupOthers) {
        try {
          const { stdout } = await execAsync(`${geminiCommandPrefix} mcp list --scope user`);
          const lines = stdout
            .split('\n')
            .filter(line => line.trim() && !line.includes('Configured MCP servers:'));

          for (const line of lines) {
            // Remove ANSI color codes first
            const cleanLine = line.replace(/\x1B\[[0-9;]*m/g, '');
            const match = cleanLine.match(/^[\s\S]*?([^:]+):/);
            if (match) {
              const serverName = match[1].trim();
              if (serverName !== mcpServerName) {
                try {
                  await execAsync(`${geminiCommandPrefix} mcp remove --scope user "${serverName}"`);
                  removedServers.push(serverName);
                } catch (removeError) {
                  console.warn(`Failed to remove MCP server ${serverName}:`, removeError);
                }
              }
            }
          }
        } catch (listError) {
          console.warn('Failed to list existing MCP servers:', listError);
        }
      }

      // Add our MCP server
      const addCommand = `${geminiCommandPrefix} mcp add --scope user "${mcpServerName}" "${nodePath}" -- "${mcpServerPath}" "--agent-id" "${agentId}"`;

      try {
        await execAsync(addCommand);

        res.json({
          success: true,
          message: `MCP server configured for agent ${agentId}`,
          serverName: mcpServerName,
          removedServers,
          isolationCommand: `${geminiCommandPrefix} --allowed-mcp-server-names ${mcpServerName}`,
        });
      } catch (addError) {
        res.status(500).json({
          success: false,
          error: `Failed to add MCP server: ${addError instanceof Error ? addError.message : addError}`,
          removedServers, // Still report what we cleaned up
        });
      }
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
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
      const geminiCommandPrefix = getBundledGeminiCommandPrefix();

      // Check if Gemini CLI is available
      try {
        await execAsync(`${geminiCommandPrefix} --version`);
      } catch {
        return res.status(400).json({
          success: false,
          error: 'Bundled Gemini CLI unavailable',
        });
      }

      // Remove the MCP server
      try {
        await execAsync(`${geminiCommandPrefix} mcp remove --scope user "${mcpServerName}"`);

        res.json({
          success: true,
          message: `MCP server removed for agent ${agentId}`,
          serverName: mcpServerName,
        });
      } catch (removeError) {
        res.status(500).json({
          success: false,
          error: `Failed to remove MCP server: ${removeError instanceof Error ? removeError.message : removeError}`,
        });
      }
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      });
    }
  });

  /**
   * Health check for Gemini router
   */
  router.get('/health', (_req, res) => {
    res.json({
      success: true,
      service: 'gemini-router',
      timestamp: new Date().toISOString(),
      platform: process.platform,
    });
  });

  return router;
}
