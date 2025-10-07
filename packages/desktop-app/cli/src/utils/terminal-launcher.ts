import { exec } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface PodmanMountOptions {
  sessionPath: string;
  claudeConfigPath?: string;
  codexConfigPath?: string;
  nodeExecutablePath?: string;
  claudeCliPath?: string;
  additionalMounts?: Array<{ host: string; container: string }>;
}

/**
 * Build a Podman run command with specific volume mounts
 * Used for running CLI tools in isolated containers
 */
export function buildPodmanRunCommand(
  image: string,
  commandArgs: string[],
  mounts: PodmanMountOptions,
  nodeExecutable?: string,
  cliPath?: string
): string {
  const volumeArgs: string[] = [];

  // Mount session directory
  volumeArgs.push(`-v "${mounts.sessionPath}:/session"`);

  // Mount Claude config if exists
  if (mounts.claudeConfigPath) {
    volumeArgs.push(`-v "${mounts.claudeConfigPath}:/root/.claude.json:ro"`);
  }

  // Mount Codex config if exists
  if (mounts.codexConfigPath) {
    volumeArgs.push(`-v "${mounts.codexConfigPath}:/root/.config/codex:ro"`);
  }

  // Mount node executable directory (so we have node available)
  if (mounts.nodeExecutablePath) {
    const nodeDir = path.dirname(mounts.nodeExecutablePath);
    volumeArgs.push(`-v "${nodeDir}:/usr/local/node:ro"`);
  }

  // Mount Claude CLI directory
  if (mounts.claudeCliPath) {
    const claudeDir = path.dirname(mounts.claudeCliPath);
    volumeArgs.push(`-v "${claudeDir}:/usr/local/claude-cli:ro"`);
  }

  // Mount additional directories
  if (mounts.additionalMounts) {
    for (const mount of mounts.additionalMounts) {
      volumeArgs.push(`-v "${mount.host}:${mount.container}"`);
    }
  }

  // Build the command to run inside the container
  const containerNodePath = '/usr/local/node/node';
  const containerCliPath = cliPath ? `/usr/local/claude-cli/${path.basename(cliPath)}` : '';

  // Escape arguments properly for shell execution
  const escapedArgs = commandArgs.map(arg => {
    // If arg contains spaces or special chars, wrap in single quotes
    if (arg.includes(' ') || arg.includes('"') || arg.includes("'")) {
      return `'${arg.replace(/'/g, "'\\''")}'`;
    }
    return arg;
  });

  const fullCommand = `${containerNodePath} ${containerCliPath} ${escapedArgs.join(' ')}`;

  // Build full podman run command
  const podmanCmd = [
    'podman run',
    '--rm',           // Remove container when done
    '-it',            // Interactive terminal
    ...volumeArgs,
    '--workdir /session',  // Start in session directory
    '-e PATH=/usr/local/node:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    image,
    '/bin/sh -c',
    `"${fullCommand}"`
  ].join(' ');

  return podmanCmd;
}

/**
 * Open a new Terminal window with the specified command
 * Uses AppleScript on macOS to open Terminal.app with a script file
 */
export async function openTerminalWindow(
  command: string,
  workingDirectory?: string
): Promise<void> {
  const homeDir = os.homedir();
  const expandedWorkingDir = workingDirectory
    ? workingDirectory.replace(/^~/, homeDir)
    : process.cwd();

  if (process.platform === 'darwin') {
    // macOS: Use Terminal.app with AppleScript via temp script file
    const cdCommand = `cd "${expandedWorkingDir}"`;
    const fullCommand = `${cdCommand} && ${command}`;

    // Create temp script file
    const tempDir = path.join(os.tmpdir(), 'aglit-cli');
    await fs.mkdir(tempDir, { recursive: true });

    const scriptId = `launch-${Date.now()}-${Math.random().toString(36).substr(2, 6)}.sh`;
    const scriptPath = path.join(tempDir, scriptId);

    // Write command to temp script file
    await fs.writeFile(scriptPath, `#!/bin/bash\n${fullCommand}\n`, { mode: 0o755 });

    // osascript runs the script file in a new terminal window
    const terminalCommand = `osascript -e 'tell application "Terminal" to do script "${scriptPath}"' -e 'tell application "Terminal" to activate'`;

    // Execute asynchronously without waiting
    exec(terminalCommand, (error) => {
      if (error) {
        console.error('❌ [TerminalLauncher] Terminal opening failed:', error);
      } else {
        console.log('✅ [TerminalLauncher] Terminal opened successfully');
      }

      // Cleanup temp script after 5 seconds
      setTimeout(async () => {
        try {
          await fs.unlink(scriptPath);
        } catch (cleanupError) {
          // Ignore cleanup errors
        }
      }, 5000);
    });

    return;
  } else if (process.platform === 'win32') {
    // Windows: Use cmd - NON-BLOCKING
    const cdCommand = `cd /d "${expandedWorkingDir}"`;
    const fullCommand = `${cdCommand} && ${command}`;
    const terminalCommand = `start cmd /k "${fullCommand}"`;

    exec(terminalCommand, (error) => {
      if (error) {
        console.error('❌ [TerminalLauncher] Terminal opening failed:', error);
      } else {
        console.log('✅ [TerminalLauncher] Terminal opened successfully');
      }
    });
    return;
  } else {
    // Linux: Try common terminal emulators
    const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];

    for (const terminal of terminals) {
      try {
        const cdCommand = `cd "${expandedWorkingDir}"`;
        const fullCommand = `${cdCommand} && ${command}`;
        const terminalCommand = `${terminal} --working-directory="${expandedWorkingDir}" -e "bash -c '${fullCommand}; exec bash'"`;

        exec(terminalCommand, (error) => {
          if (error) {
            console.error('❌ [TerminalLauncher] Terminal opening failed:', error);
          } else {
            console.log('✅ [TerminalLauncher] Terminal opened successfully');
          }
        });
        return;
      } catch {
        // Terminal not found, try next
      }
    }
    console.error('❌ [TerminalLauncher] No suitable terminal emulator found');
  }
}
