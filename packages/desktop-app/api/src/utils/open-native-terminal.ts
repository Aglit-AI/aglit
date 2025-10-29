import { exec } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Open a native terminal window in the given directory and optionally run a command.
 * Falls back gracefully across macOS, Windows, and common Linux terminal emulators.
 */
export async function openNativeTerminalWindow(
  workingDirectory: string | undefined,
  initialCommand?: string
): Promise<void> {
  const homeDir = os.homedir();
  const expandedWorkingDir = workingDirectory
    ? workingDirectory.replace(/^~/, homeDir)
    : homeDir;
  const normalizedCommand = initialCommand?.trim();

  const logLaunch = (success: boolean, message?: string) => {
    if (success) {
      console.log(
        `🚀 [NativeTerminal] Opened terminal in "${expandedWorkingDir}"${
          normalizedCommand ? ` running "${normalizedCommand}"` : ''
        }`
      );
    } else {
      console.warn(
        `⚠️ [NativeTerminal] Failed to open terminal in "${expandedWorkingDir}"${
          normalizedCommand ? ` running "${normalizedCommand}"` : ''
        }${message ? `: ${message}` : ''}`
      );
    }
  };

  try {
    if (process.platform === 'darwin') {
      const tempDir = path.join(os.tmpdir(), 'aglit-terminal-launch');
      await fs.mkdir(tempDir, { recursive: true });

      const scriptId = `launch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.sh`;
      const scriptPath = path.join(tempDir, scriptId);

      const scriptLines = ['#!/bin/bash', `cd "${expandedWorkingDir}"`];
      if (normalizedCommand) {
        scriptLines.push(normalizedCommand);
      }
      scriptLines.push('exec "$SHELL"');

      await fs.writeFile(scriptPath, `${scriptLines.join('\n')}\n`, { mode: 0o755 });

      const escapedPath = scriptPath.replace(/"/g, '\\"');
      const osaCommand =
        `osascript -e 'tell application "Terminal" to do script "bash ${escapedPath}"' ` +
        `-e 'tell application "Terminal" to activate'`;

      exec(osaCommand, error => {
        if (error) {
          logLaunch(false, error.message);
        } else {
          logLaunch(true);
        }

        setTimeout(() => {
          fs.unlink(scriptPath).catch(() => undefined);
        }, 5000);
      });
      return;
    }

    if (process.platform === 'win32') {
      const cdCommand = `cd /d "${expandedWorkingDir}"`;
      const fullCommand = normalizedCommand ? `${cdCommand} && ${normalizedCommand}` : cdCommand;
      const terminalCommand = `start cmd /k "${fullCommand}"`;

      exec(terminalCommand, error => {
        if (error) {
          logLaunch(false, error.message);
        } else {
          logLaunch(true);
        }
      });
      return;
    }

    // Linux / other Unix environments: try common terminal emulators
    const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
    const launchResults = await Promise.all(
      terminals.map(async terminalBinary => {
        try {
          await execAsync(`which ${terminalBinary}`);

          const cdCommand = `cd "${expandedWorkingDir}"`;
          const fullCommand = normalizedCommand
            ? `${cdCommand} && ${normalizedCommand}`
            : cdCommand;
          const terminalCommand =
            terminalBinary === 'xterm'
              ? `${terminalBinary} -e bash -c '${fullCommand}; exec bash'`
              : `${terminalBinary} --working-directory="${expandedWorkingDir}" -e bash -c '${fullCommand}; exec bash'`;

          await execAsync(terminalCommand);
          logLaunch(true);
          return true;
        } catch {
          return false;
        }
      })
    );

    if (launchResults.some(Boolean)) {
      return;
    }

    logLaunch(false, 'No supported terminal emulator found.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logLaunch(false, message);
  }
}
