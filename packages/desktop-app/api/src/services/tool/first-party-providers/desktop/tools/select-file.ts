import { CallToolResult } from '@aglit-ai/types';
import * as path from 'path';
import { promises as fs } from 'fs';
import { container } from 'tsyringe';
import mime from 'mime';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { BaseBrowserTool, BrowserToolRunResult } from '../../browser/base-browser-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * Sets a file on an input element using the DataTransfer API.
 * This bypasses the native file picker by programmatically creating a File object
 * and setting it on the input element.
 */
export class DesktopSelectFileTool extends BaseBrowserTool {
  constructor(_desktopService?: any, _securityService?: any) {
    // Resolve BrowserService from container since DesktopProvider passes DesktopService
    const browserService = container.resolve<BrowserService>('BrowserService');
    super(browserService);
  }

  get id(): string {
    return 'p1_desktop_select_file';
  }

  get name(): string {
    return 'p1_desktop_select_file';
  }

  get displayName(): string {
    return 'Set File on Input';
  }

  get description(): string {
    return `Set a file on an <input type="file"> element using JavaScript. This bypasses the native file picker dialog by programmatically setting the file. The file content is loaded into memory and injected into the page.`;
  }

  get shortDescription(): string {
    return 'Set a file on a file input element';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Files', 'Browser'];
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return false; // File operations require user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        filePath: {
          type: 'string',
          description: 'Absolute path to the file to set on the input element.',
        },
        selector: {
          type: 'string',
          description:
            'CSS selector for the file input element. Defaults to \'input[type="file"]\' if not specified.',
          default: 'input[type="file"]',
        },
        windowId: {
          type: 'string',
          description: 'The browser window ID to execute the file injection in.',
        },
      },
      required: ['filePath', 'windowId'],
    };
  }

  validateArgs(args: any): void {
    if (!args?.filePath || typeof args.filePath !== 'string' || args.filePath.trim().length === 0) {
      throw new Error('filePath is required and must be a non-empty string.');
    }

    if (!path.isAbsolute(args.filePath.trim())) {
      throw new Error('filePath must be an absolute path (starts with / on macOS).');
    }

    if (!args?.windowId) {
      throw new Error('windowId is required.');
    }

    if (args.selector !== undefined && typeof args.selector !== 'string') {
      throw new Error('selector must be a string when provided.');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const filePath = args.filePath.trim();
    const selector = (args.selector?.trim() || 'input[type="file"]');
    const windowId = this.getBrowserId(args, context);
    const agentId = this.resolveAgentId(args, context);

    // Read and validate the file
    let fileBuffer: Buffer;
    let fileStats: import('fs').Stats;
    try {
      fileStats = await fs.stat(filePath);
      if (!fileStats.isFile()) {
        return this.errorResult('The provided path exists but is not a file.');
      }
      fileBuffer = await fs.readFile(filePath);
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return this.errorResult(`File not found at ${filePath}`);
      }
      return this.errorResult(`Failed to read file: ${error.message}`);
    }

    const fileName = path.basename(filePath);
    const mimeType = mime.getType(filePath) || 'application/octet-stream';
    const fileBase64 = fileBuffer.toString('base64');

    // Build JavaScript code to inject the file using DataTransfer API
    const jsCode = `
(function() {
  try {
    var selector = ${JSON.stringify(selector)};
    var input = document.querySelector(selector);
    if (!input) {
      return JSON.stringify({ success: false, error: 'File input not found with selector: ' + selector });
    }
    if (input.tagName !== 'INPUT' || input.type !== 'file') {
      return JSON.stringify({ success: false, error: 'Element is not a file input: ' + input.tagName + '[type=' + (input.type || 'undefined') + ']' });
    }

    var base64 = ${JSON.stringify(fileBase64)};
    var mimeType = ${JSON.stringify(mimeType)};
    var fileName = ${JSON.stringify(fileName)};

    // Decode base64 to binary
    var binaryString = atob(base64);
    var bytes = new Uint8Array(binaryString.length);
    for (var i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Create File object
    var file = new File([bytes], fileName, { type: mimeType });

    // Use DataTransfer to set the file
    var dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    input.files = dataTransfer.files;

    // Dispatch change event to notify the application
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('input', { bubbles: true }));

    return JSON.stringify({
      success: true,
      fileName: input.files[0].name,
      fileSize: input.files[0].size,
      fileType: input.files[0].type
    });
  } catch (e) {
    return JSON.stringify({ success: false, error: e.message || String(e) });
  }
})()`;

    // Execute the JavaScript in the browser
    console.log(
      `📂 [SelectFile] Injecting file "${fileName}" (${this.formatFileSize(fileStats.size)}) into ${selector}`
    );

    const jsResult = await this.browserService.executeJavaScript(windowId, jsCode);

    if (!jsResult.success) {
      return this.errorResult(
        `JavaScript execution failed: ${jsResult.error || 'Unknown error'}`
      );
    }

    // Parse the result from the injected script
    let parsedResult: { success: boolean; fileName?: string; fileSize?: number; fileType?: string; error?: string };
    try {
      const returnValue = jsResult.returnValue;
      if (typeof returnValue === 'string') {
        parsedResult = JSON.parse(returnValue);
      } else if (typeof returnValue === 'object' && returnValue !== null) {
        parsedResult = returnValue as any;
      } else {
        return this.errorResult('Unexpected response from file injection script.');
      }
    } catch (parseError) {
      return this.errorResult(
        `Failed to parse injection result: ${jsResult.returnValue}`
      );
    }

    if (!parsedResult.success) {
      return this.errorResult(parsedResult.error || 'File injection failed.');
    }

    const summaryLines = [
      `📂 File set successfully: ${parsedResult.fileName}`,
      `Size: ${this.formatFileSize(parsedResult.fileSize || 0)}`,
      `Type: ${parsedResult.fileType || mimeType}`,
      `Selector: ${selector}`,
      `Window: ${windowId}`,
    ];

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: summaryLines.join('\n'),
        },
      ],
      isError: false,
      _meta: {
        action: 'set_file',
        windowId,
        agentId,
        filePath,
        fileName: parsedResult.fileName,
        fileSize: parsedResult.fileSize,
        fileType: parsedResult.fileType,
        selector,
      },
    };

    return {
      result,
      skipAutomaticCapture: true,
    };
  }

  private errorResult(message: string): BrowserToolRunResult {
    return {
      result: {
        content: [
          {
            type: 'text',
            text: `❌ Error: ${message}`,
          },
        ],
        isError: true,
      },
      skipAutomaticCapture: true,
    };
  }

  private formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
  }
}
