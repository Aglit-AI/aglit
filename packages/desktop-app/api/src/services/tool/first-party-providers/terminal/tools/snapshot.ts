import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal-service';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';
import { DesktopService } from '../../desktop/desktop-service';
import { pathToFileURL } from 'url';
import * as path from 'path';
import * as fs from 'fs';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { promisify } from 'util';
import { exec } from 'child_process';

const storageManager = new FileStorageManager();
const execAsync = promisify(exec);

/**
 * Snapshot tool - captures complete terminal session state for flow recreation
 */
export class TerminalSnapshotTool {
  private desktopService?: DesktopService;

  constructor(desktopService?: DesktopService) {
    this.desktopService = desktopService;
  }
  get name(): string {
    return '1p_terminal_terminal_snapshot';
  }

  get id(): string {
    return '1p_terminal_terminal_snapshot';
  }

  get description(): string {
    return 'Capture a complete snapshot of the terminal session state including command history, terminal buffer content, environment variables, and working directory. Use this to create a comprehensive checkpoint for recreating terminal sessions, debugging, or sharing complete terminal context. This captures everything not automatically saved by other tools.';
  }

  get shortDescription(): string {
    return 'Capture complete terminal session snapshot';
  }

  get categories(): string[] {
    return ['Terminal', 'Debugging', 'Session Management'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        description: {
          type: 'string',
          description:
            'Optional description of what this snapshot captures (e.g., "Before build", "After deployment")',
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    // No arguments to validate
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: any
  ): Promise<CallToolResult> {
    let sessionId: string | undefined;

    try {
      this.validateArgs(args);

      sessionId = context?.sessionId;
      if (!sessionId) {
        return {
          content: [
            {
              type: 'text',
              text: 'sessionId is required in MCP context. This should be provided automatically by the MCP server.',
            },
          ],
          isError: true,
        };
      }

      const { description } = args;

      console.log(`📸 [TerminalSnapshot] Creating comprehensive snapshot for session ${sessionId}`);
      if (description) {
        console.log(`📝 [TerminalSnapshot] Description: ${description}`);
      }

      // Get or create the terminal session
      let session = terminalService.getSession(sessionId);
      const needsRecovery = !session || !session.isActive;

      if (needsRecovery) {
        const reason = !session ? 'not found' : 'inactive (PTY exited)';
        console.log(
          `📸 [TerminalSnapshot] Session ${sessionId} ${reason}, creating new session automatically`
        );

        // Auto-create session using terminal profile settings from context
        const securityOptions: any = {
          headless: true,
        };

        // Use terminal profile settings if available (loaded by terminal-provider)
        const terminalProfileSettings = (context as any)?.terminalProfileSettings;
        if (terminalProfileSettings?.securitySettings) {
          console.log(
            `🔒 [TerminalSnapshot] Using terminal profile settings for auto-created session`
          );
          const profileSecurity = terminalProfileSettings.securitySettings;

          if (profileSecurity.executionMode) {
            securityOptions.executionMode = profileSecurity.executionMode;
          }
          if (profileSecurity.containerRuntime) {
            securityOptions.containerRuntime = profileSecurity.containerRuntime;
          }
          if (Array.isArray(profileSecurity.allowedCommands)) {
            securityOptions.allowedCommands = [...profileSecurity.allowedCommands];
          }
          if (Array.isArray(profileSecurity.allowedReadDirectories)) {
            securityOptions.allowedReadDirectories = [...profileSecurity.allowedReadDirectories];
          }
          if (Array.isArray(profileSecurity.allowedWriteDirectories)) {
            securityOptions.allowedWriteDirectories = [...profileSecurity.allowedWriteDirectories];
          }
          if (profileSecurity.environmentVariables) {
            securityOptions.environmentVariables = { ...profileSecurity.environmentVariables };
          }
        }

        // Also inherit any security settings from tool context (may override profile)
        if (context?.toolContext?.securitySettings) {
          const securitySettings = context.toolContext.securitySettings;
          if (Array.isArray(securitySettings.allowedCommands)) {
            securityOptions.allowedCommands = [...securitySettings.allowedCommands];
          }
          if (Array.isArray(securitySettings.allowedReadDirectories)) {
            securityOptions.allowedReadDirectories = [...securitySettings.allowedReadDirectories];
          }
          if (Array.isArray(securitySettings.allowedWriteDirectories)) {
            securityOptions.allowedWriteDirectories = [...securitySettings.allowedWriteDirectories];
          }
        }

        session = await terminalService.getOrCreateSession(
          sessionId,
          securityOptions,
          context?.agentId
        );
        console.log(
          `✅ [TerminalSnapshot] Auto-created session ${sessionId} with executionMode: ${securityOptions.executionMode || 'unrestricted'}`
        );
      }

      // Verify session was successfully created/recovered
      if (!session) {
        return {
          content: [
            {
              type: 'text',
              text: `**Failed to Create Terminal Session**

Unable to create or recover terminal session \`${sessionId}\`.

Please check the terminal service logs for more details.`,
            },
          ],
          isError: true,
          _meta: {
            error: 'Session creation failed',
            sessionId,
          },
        };
      }

      const snapshotTimestamp = new Date();
      const snapshotId = snapshotTimestamp.toISOString().replace(/[:.]/g, '-');

      const commandHistory = [...session.commandHistory];

      let terminalBuffer = '';
      if (session.headless) {
        terminalBuffer = commandHistory
          .map(entry => {
            let line = '';
            if (entry.command) {
              line += entry.command;
              if (entry.output) {
                line += `\n${entry.output}`;
              }
            }
            return line;
          })
          .filter(line => line.length > 0)
          .join('\n');
      } else {
        terminalBuffer = `Visible terminal session (tmux: aglit-terminal-${sessionId})\nUse 'view_terminal' with sessionId to see live terminal output.\nThis snapshot captures command history and metadata only.`;
      }

      const sessionMetadata = {
        sessionId: session.sessionId,
        agentId: session.agentId,
        createdAt: session.createdAt.toISOString(),
        lastActivity: session.lastActivity.toISOString(),
        isActive: session.isActive,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        headless: session.headless,
        environmentVariables: session.environmentVariables,
        commandCount: commandHistory.length,
      };

      const snapshotRecord = {
        id: snapshotId,
        createdAt: snapshotTimestamp.toISOString(),
        description: description || 'Manual terminal snapshot',
        session: sessionMetadata,
        commandHistory,
        terminalBuffer,
        stats: {
          commandCount: commandHistory.length,
          terminalBufferLength: terminalBuffer.length,
          environmentVariableCount: Object.keys(session.environmentVariables).length,
        },
      };

      await terminalService.saveTerminalSnapshot(session, snapshotId, snapshotRecord);

      const storageNamespace = `agents/${session.agentId || 'default'}/sessions/${sessionId}/terminal/snapshots`;

      const content: any[] = [
        {
          type: 'text',
          text: `✅ **Terminal Snapshot Saved**

**Session**: ${sessionId}
**Agent**: ${session.agentId || 'default'}
**Snapshot ID**: ${snapshotId}
**Storage Namespace**: \`${storageNamespace}\` (key \`${snapshotId}\`)

**Command History**: ${commandHistory.length} entries captured
**Terminal Buffer Size**: ${terminalBuffer.length} characters

Retrieve with:
- \`storageManager.get('${storageNamespace}', '${snapshotId}')\`
- \`storageManager.list('${storageNamespace}')\`

Use this snapshot as a comprehensive reference point for recreating terminal session state.`,
        },
      ];

      // Capture screenshot if in visible mode (non-headless)
      if (!session.headless) {
        const screenshot = await this.captureTerminalScreenshot(context);
        if (screenshot) {
          content.push({
            type: 'resource_link',
            name: 'Terminal Screenshot',
            uri: screenshot.sessionAssetUri || screenshot.fileUri,
            mimeType: 'image/png',
            description: 'Screenshot of the terminal at snapshot time',
            _meta: {
              sessionId,
              snapshotId,
              screenshotPath: screenshot.sharedPath,
              source: 'terminal_snapshot',
            },
          });
        }
      }

      const baseResult: CallToolResult = {
        content,
        isError: false,
        _meta: {
          sessionId,
          snapshotId,
          storageNamespace,
          commandCount: commandHistory.length,
          terminalBufferLength: terminalBuffer.length,
        },
      };

      return augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId);
    } catch (error: any) {
      console.error(`❌ [TerminalSnapshot] Error:`, error);

      return {
        content: [
          {
            type: 'text',
            text: `**Snapshot Error**

**Error:** ${error.message}

**Common issues:**
- Session does not exist or is closed
- File system permissions
- Disk space issues

Use \`open_terminal\` to create a session or check session status with \`view_terminal\`.`,
          },
        ],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'terminal_snapshot',
          sessionId,
        },
      };
    }
  }

  /**
   * Capture a screenshot of the terminal window if in visible mode
   */
  private async captureTerminalScreenshot(
    context?: any
  ): Promise<{
    fileUri: string;
    sessionAssetUri?: string;
    sharedPath?: string;
  } | null> {
    if (!this.desktopService || !context?.agentId || !context?.sessionId) {
      return null;
    }

    try {
      // Get Terminal.app windows
      const windows = await this.desktopService.getWindows('com.apple.Terminal');
      if (!windows || windows.length === 0) {
        console.log('⚠️ [TerminalSnapshotTool] No Terminal.app windows found for screenshot');
        return null;
      }

      // Use the frontmost terminal window, or first available
      const targetWindow = windows.find(w => w.isFrontmost) || windows[0];

      // Create screenshots directory
      const screenshotsDir = storageManager.getFullFilePath(
        ['agents', context.agentId, 'sessions', context.sessionId, 'terminal', 'screenshots'],
        { ensureDirectory: true }
      );

      await fs.promises.mkdir(screenshotsDir, { recursive: true });

      // Generate filename with timestamp
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `terminal-snapshot-${timestamp}.png`;
      const outputPath = path.join(screenshotsDir, filename);

      // Capture screenshot using macOS screencapture
      await execAsync(`screencapture -l ${targetWindow.id} -x -t png "${outputPath}"`);

      // Build URIs
      const fileUri = pathToFileURL(outputPath).toString();
      const encodedAgent = encodeURIComponent(context.agentId);
      const encodedSession = encodeURIComponent(context.sessionId);
      const sessionAssetUri = `/session-assets/${encodedAgent}/${encodedSession}/terminal/screenshots/${encodeURIComponent(filename)}`;
      const sharedPath = `~/.aglit-ai/agents/${context.agentId}/sessions/${context.sessionId}/terminal/screenshots/${filename}`;

      console.log('📸 [TerminalSnapshotTool] Captured terminal screenshot', {
        agentId: context.agentId,
        sessionId: context.sessionId,
        outputPath,
        sessionAssetUri,
        sharedPath,
      });

      return {
        fileUri,
        sessionAssetUri,
        sharedPath,
      };
    } catch (error) {
      console.warn('⚠️ [TerminalSnapshotTool] Failed to capture terminal screenshot:', error);
      return null;
    }
  }
}
