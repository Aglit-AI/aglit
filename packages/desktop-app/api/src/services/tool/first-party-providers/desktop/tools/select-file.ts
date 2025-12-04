import { CallToolResult } from '@aglit-ai/types';
import * as path from 'path';
import { promises as fs } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';

import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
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
  reactivateWithShortcut: boolean;
  postSelectionDelaySeconds: number;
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
          description:
            'Absolute path to the file that should be selected in the open dialog. Provide this or folderPath + fileName.',
        },
        folderPath: {
          type: 'string',
          description:
            'Absolute folder path that contains the file (used with fileName when filePath is not provided).',
        },
        fileName: {
          type: 'string',
          description:
            'Name of the file inside folderPath. Overrides the basename from filePath when both are provided.',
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
        postSelectionWaitMs: {
          type: 'number',
          description:
            'Extra milliseconds to wait after confirming the filename. Helpful for very slow dialogs.',
          default: 400,
        },
        confirmSelection: {
          type: 'boolean',
          description:
            'Whether to press Return after typing the filename (true = selects and closes the dialog). Set to false to leave the file highlighted without confirming.',
          default: true,
        },
        reactivateDialogWithOpenShortcut: {
          type: 'boolean',
          description:
            'Send ⌘O before typing to make sure the Open dialog is frontmost. Enable when the sheet loses focus.',
          default: false,
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    const hasFilePath = typeof args.filePath === 'string' && args.filePath.trim().length > 0;
    const hasFolder =
      typeof args.folderPath === 'string' && args.folderPath.trim().length > 0 ? true : false;
    const hasFileName =
      typeof args.fileName === 'string' && args.fileName.trim().length > 0 ? true : false;

    if (!hasFilePath && !(hasFolder && hasFileName)) {
      throw new Error('Provide either filePath or folderPath + fileName.');
    }

    if (hasFilePath && !path.isAbsolute(args.filePath.trim())) {
      throw new Error('filePath must be absolute (starts with / on macOS).');
    }

    if (hasFolder && !path.isAbsolute(args.folderPath.trim())) {
      throw new Error('folderPath must be absolute when provided.');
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

    const filePathInput =
      typeof args.filePath === 'string' && args.filePath.trim().length > 0
        ? args.filePath.trim()
        : undefined;
    const folderPathInput =
      typeof args.folderPath === 'string' && args.folderPath.trim().length > 0
        ? args.folderPath.trim()
        : undefined;
    const fileNameInput =
      typeof args.fileName === 'string' && args.fileName.trim().length > 0
        ? args.fileName.trim()
        : undefined;

    let resolvedPath: string;
    let folderPath: string;
    let fileName: string;

    if (filePathInput) {
      resolvedPath = filePathInput;
      folderPath = folderPathInput ?? path.dirname(filePathInput);
      fileName = fileNameInput ?? path.basename(filePathInput);
    } else {
      folderPath = folderPathInput!;
      fileName = fileNameInput!;
      resolvedPath = path.join(folderPath, fileName);
    }

    await this.ensureFileExists(resolvedPath);

    const preDialogDelaySeconds = this.clampSeconds(args.waitForDialogMs ?? 250, 0, 5);
    const postNavigateDelaySeconds = this.clampSeconds(args.waitAfterNavigateMs ?? 800, 0, 10);
    const confirmSelection = args.confirmSelection !== false;
    const postSelectionDelaySeconds = this.clampSeconds(args.postSelectionWaitMs ?? 400, 0, 10);
    const reactivateWithShortcut = args.reactivateDialogWithOpenShortcut === true;

    try {
      await this.runSelectionScript({
        folderPath,
        fileName,
        targetBundleId: args.applicationBundleId,
        targetAppName: args.applicationName,
        preDialogDelaySeconds,
        postNavigateDelaySeconds,
        confirmSelection,
        reactivateWithShortcut,
        postSelectionDelaySeconds,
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
      reactivateWithShortcut,
      postSelectionDelaySeconds,
    } = options;

    const script = `
const targetBundleId = ${JSON.stringify(targetBundleId ?? '')};
const targetAppName = ${JSON.stringify(targetAppName ?? '')};
const folderPath = ${JSON.stringify(folderPath)};
const fileName = ${JSON.stringify(fileName)};
const preDialogDelay = ${preDialogDelaySeconds};
const postNavigateDelay = ${postNavigateDelaySeconds};
const shouldConfirm = ${confirmSelection ? 'true' : 'false'};
const reactivateWithShortcut = ${reactivateWithShortcut ? 'true' : 'false'};
const postSelectionDelay = ${postSelectionDelaySeconds};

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

  if (reactivateWithShortcut) {
    systemEvents.keystroke('o', { using: ['command down'] });
    delay(0.25);
  }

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
    if (postSelectionDelay > 0) {
      delay(postSelectionDelay);
    }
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
