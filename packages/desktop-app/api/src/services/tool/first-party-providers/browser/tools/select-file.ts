import { CallToolResult } from '@aglit-ai/types';
import * as path from 'path';
import { promises as fs } from 'fs';
import { inject, singleton } from 'tsyringe';

const mime = require('mime') as {
  getType: (value: string) => string | null;
};

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import { BaseBrowserTool, BrowserToolRunResult } from '../../browser/base-browser-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * Upload a file to an <input type="file"> by injecting it with JavaScript.
 * This bypasses the native picker and works for most browser upload controls.
 */
@singleton()
export class BrowserSelectFileTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_select_file';
  }

  get name(): string {
    return 'p1_browser_select_file';
  }

  get displayName(): string {
    return 'Upload File to Input';
  }

  get description(): string {
    return `Upload a file to a web form by injecting it into an <input type="file"> using JavaScript. This bypasses the native file picker dialog—use it to attach files to various upload inputs.`;
  }

  get shortDescription(): string {
    return 'Upload a file to a browser file input';
  }

  get categories(): string[] {
    return ['Browser', 'Files'];
  }

  get providerId(): string {
    return 'browser';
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
    if (args.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const filePath = args.filePath.trim();
    const selector = args.selector?.trim() || 'input[type="file"]';
    const windowId = this.getBrowserTabOrWindowId(args, context);
    const tabId = this.getTabId(args);
    const agentId = this.resolveAgentId(args, context);

    // Validate the file exists (prefer path-based backends; avoid reading file bytes when possible).
    let fileStats: import('fs').Stats;
    try {
      fileStats = await fs.stat(filePath);
      if (!fileStats.isFile()) {
        return this.errorResult('The provided path exists but is not a file.');
      }
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return this.errorResult(`File not found at ${filePath}`);
      }
      return this.errorResult(`Failed to stat file: ${error.message}`);
    }

    const fileName = path.basename(filePath);
    const mimeType = mime.getType(filePath) || 'application/octet-stream';

    // Try CDP/Playwright path-based upload first (no base64 / huge JS payload).
    const setResult = await this.browserService.setFileInputFiles(windowId, selector, [filePath], {
      tabId,
    });
    if (setResult.success) {
      const summaryLines = [
        `📂 File set successfully: ${fileName}`,
        `Size: ${this.formatFileSize(fileStats.size)}`,
        `Type: ${mimeType}`,
        `Selector: ${selector}`,
        `Window: ${windowId}`,
        `Backend: ${setResult.backend || 'unknown'}`,
      ];

      const result: CallToolResult = {
        content: [{ type: 'text', text: summaryLines.join('\n') }],
        isError: false,
        _meta: {
          action: 'set_file',
          windowId,
          tabId,
          agentId,
          filePath,
          fileName,
          fileSize: fileStats.size,
          fileType: mimeType,
          selector,
          backend: setResult.backend,
        },
      };

      return { result, skipAutomaticCapture: true };
    }

    // If the extension/CDP path was attempted, surface the concrete backend error instead of
    // silently falling back to JS injection. This keeps uploads "real" and avoids opaque E2BIG
    // failures when large files are inlined into script payloads.
    if (setResult.extensionAttempted || setResult.backend === 'extension') {
      return this.errorResult(
        `Path-based file upload failed via Chrome extension: ${setResult.error || 'Unknown error'}`
      );
    }

    const maxJsFallbackBytes = 256 * 1024;
    if (fileStats.size > maxJsFallbackBytes) {
      return this.errorResult(
        `Path-based upload failed and JS fallback is disabled for files larger than ${this.formatFileSize(maxJsFallbackBytes)}. Original error: ${setResult.error || 'Unknown error'}`
      );
    }

    // Fallback: read and inject bytes via JS (works in more places, but can hit size limits).
    let fileBuffer: Buffer;
    try {
      fileBuffer = await fs.readFile(filePath);
    } catch (error: any) {
      return this.errorResult(`Failed to read file: ${error.message}`);
    }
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
      `📂 [SelectFile] Injecting file "${fileName}" (${this.formatFileSize(
        fileStats.size
      )}) into ${selector}`
    );
    if (setResult.error) {
      console.warn(
        `⚠️ [SelectFile] Path-based backend failed; using JS injection: ${setResult.error}`
      );
    }

    const jsResult = await this.browserService.executeJavaScript(windowId, jsCode, { tabId });

    if (!jsResult.success) {
      return this.errorResult(`JavaScript execution failed: ${jsResult.error || 'Unknown error'}`);
    }

    // Parse the result from the injected script
    let parsedResult: {
      success: boolean;
      fileName?: string;
      fileSize?: number;
      fileType?: string;
      error?: string;
    };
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
      return this.errorResult(`Failed to parse injection result: ${jsResult.returnValue}`);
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
        tabId,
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
