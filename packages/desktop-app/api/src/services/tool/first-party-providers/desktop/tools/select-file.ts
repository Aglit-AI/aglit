import { CallToolResult } from '@aglit-ai/types';
import * as path from 'path';
import { promises as fs } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';

import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

const execFileAsync = promisify(execFile);

interface RunScriptOptions {
  folderPath: string;
  fileName: string;
  targetBundleId?: string;
  targetAppName?: string;
  preDialogDelaySeconds: number;
  postNavigateDelaySeconds: number;
  confirmSelection: boolean;
}

export class DesktopSelectFileTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_select_file';
  }

  get name(): string {
    return 'p1_desktop_select_file';
  }

  get displayName(): string {
    return 'Select File to Open';
  }

  get description(): string {
    return `Selects a file in the currently open macOS file picker (NSOpenPanel) by typing the absolute path directly into the dialog. Use this immediately after a website or native app opens the system file picker so the agent can choose attachments without relying on the browser-only upload tool. Works on macOS only.`;
  }

  get shortDescription(): string {
    return 'Select a file in the Open dialog';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Files'];
  }

  get providerId(): string {
    return 'desktop';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        filePath: {
          type: 'string',
          description: 'Absolute path to the file that should be selected in the open dialog.',
        },
        applicationBundleId: {
          type: 'string',
          description:
            'Optional macOS bundle identifier of the app that spawned the dialog (e.g., com.google.Chrome). The tool activates this app before typing.',
        },
        applicationName: {
          type: 'string',
          description:
            'Alternative to bundleId when targeting apps like "Safari" or "Finder". Ignored when bundleId is provided.',
        },
        waitForDialogMs: {
          type: 'number',
          description:
            'Extra milliseconds to wait before typing (useful if the dialog takes time to appear). Default: 250ms.',
          default: 250,
        },
        waitAfterNavigateMs: {
          type: 'number',
          description:
            'Milliseconds to wait after jumping to the folder before typing the filename. Default: 800ms.',
          default: 800,
        },
        confirmSelection: {
          type: 'boolean',
          description:
            'Whether to press Return after typing the filename (true = selects and closes the dialog). Set to false to leave the file highlighted without confirming.',
          default: true,
        },
      },
      required: ['filePath'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.filePath !== 'string' || args.filePath.trim().length === 0) {
      throw new Error('filePath is required and must be a non-empty string.');
    }

    if (!path.isAbsolute(args.filePath)) {
      throw new Error('filePath must be an absolute path (starts with / on macOS).');
    }

    if (args.applicationBundleId && typeof args.applicationBundleId !== 'string') {
      throw new Error('applicationBundleId must be a string when provided.');
    }

    if (args.applicationName && typeof args.applicationName !== 'string') {
      throw new Error('applicationName must be a string when provided.');
    }

    if (args.waitForDialogMs !== undefined && typeof args.waitForDialogMs !== 'number') {
      throw new Error('waitForDialogMs must be a number when provided.');
    }

    if (args.waitAfterNavigateMs !== undefined && typeof args.waitAfterNavigateMs !== 'number') {
      throw new Error('waitAfterNavigateMs must be a number when provided.');
    }
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    if (process.platform !== 'darwin') {
      return {
        content: [
          {
            type: 'text',
            text: 'This tool is only available on macOS because it relies on the native NSOpenPanel.',
          },
        ],
        isError: true,
      };
    }

    this.desktopService.checkPlatformSupported();
    this.validateArgs(args);

    const resolvedPath = args.filePath;

    await this.ensureFileExists(resolvedPath);

    const folderPath = path.dirname(resolvedPath);
    const fileName = path.basename(resolvedPath);

    const preDialogDelaySeconds = this.clampSeconds(args.waitForDialogMs ?? 250, 0, 5);
    const postNavigateDelaySeconds = this.clampSeconds(args.waitAfterNavigateMs ?? 800, 0, 10);
    const confirmSelection = args.confirmSelection !== false;

    try {
      await this.runSelectionScript({
        folderPath,
        fileName,
        targetBundleId: args.applicationBundleId,
        targetAppName: args.applicationName,
        preDialogDelaySeconds,
        postNavigateDelaySeconds,
        confirmSelection,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error';
      return {
        content: [
          {
            type: 'text',
            text: `Failed to drive the macOS open dialog. Ensure the dialog is visible and focused, then try again.\n\n${message}`,
          },
        ],
        isError: true,
      };
    }

    const summaryLines = [
      `📂 Selected file: ${fileName}`,
      `Folder: ${folderPath}`,
      confirmSelection
        ? 'Action: Typed path and pressed Return to close the dialog.'
        : 'Action: Typed path but left the selection open (confirm manually).',
      args.applicationBundleId
        ? `Target app bundle: ${args.applicationBundleId}`
        : args.applicationName
          ? `Target app name: ${args.applicationName}`
          : 'Target app: current frontmost application',
    ];

    return {
      content: [
        {
          type: 'text',
          text: summaryLines.join('\n'),
        },
      ],
      isError: false,
    };
  }

  private async ensureFileExists(filePath: string): Promise<void> {
    try {
      const stats = await fs.stat(filePath);
      if (!stats.isFile()) {
        throw new Error('The provided path exists but is not a file.');
      }
    } catch (error: any) {
      if (error && error.code === 'ENOENT') {
        throw new Error(`File not found at ${filePath}`);
      }
      throw error;
    }
  }

  private clampSeconds(milliseconds: number, minSeconds: number, maxSeconds: number): number {
    if (!Number.isFinite(milliseconds)) {
      return minSeconds;
    }
    const seconds = Math.max(0, milliseconds) / 1000;
    return Math.min(Math.max(seconds, minSeconds), maxSeconds);
  }

  private buildJxaScript(options: RunScriptOptions): string {
    const {
      folderPath,
      fileName,
      targetBundleId,
      targetAppName,
      preDialogDelaySeconds,
      postNavigateDelaySeconds,
      confirmSelection,
    } = options;

    const script = `
const targetBundleId = ${JSON.stringify(targetBundleId ?? '')};
const targetAppName = ${JSON.stringify(targetAppName ?? '')};
const folderPath = ${JSON.stringify(folderPath)};
const fileName = ${JSON.stringify(fileName)};
const preDialogDelay = ${preDialogDelaySeconds};
const postNavigateDelay = ${postNavigateDelaySeconds};
const shouldConfirm = ${confirmSelection ? 'true' : 'false'};

function activateTargetApp() {
  if (targetBundleId) {
    try {
      const target = Application(targetBundleId);
      target.activate();
      delay(0.4);
      return true;
    } catch (error) {}
  }

  if (targetAppName) {
    try {
      const namedTarget = Application(targetAppName);
      namedTarget.activate();
      delay(0.4);
      return true;
    } catch (error) {}
  }
  return false;
}

function run() {
  const systemEvents = Application('System Events');

  if (preDialogDelay > 0) {
    delay(preDialogDelay);
  }

  activateTargetApp();
  delay(0.1);

  systemEvents.keystroke('G', { using: ['shift down', 'command down'] });
  delay(0.4);
  systemEvents.keystroke(folderPath);
  delay(0.2);
  systemEvents.keyCode(36);

  delay(postNavigateDelay + 0.2);

  systemEvents.keystroke(fileName);
  delay(0.25);

  if (shouldConfirm) {
    systemEvents.keyCode(36);
  }
}
`;
    return script;
  }

  private async runSelectionScript(options: RunScriptOptions): Promise<void> {
    const script = this.buildJxaScript(options);
    await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
  }
}
