import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { deriveBrowserStreamId } from '../../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Set Input Files tool - uploads files to file input elements without triggering native file picker
 */
@singleton()
export class SetInputFilesTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_set_input_files';
  }

  get name(): string {
    return 'p1_browser_set_input_files';
  }

  get displayName(): string {
    return 'Upload Files to Browser';
  }

  get description(): string {
    return `Upload files to file input elements (<input type="file">) without triggering the native OS file picker dialog. Uses Playwright's setInputFiles() to directly attach files to the input element.

**IMPORTANT - When to use this tool:**
Use this tool when you encounter file upload buttons/inputs on a webpage. When users click file upload buttons in normal browsing, it opens a native OS file picker dialog that's impossible to control programmatically. This tool bypasses that dialog by directly setting the files on the input element.

**Common workflow:**
1. Navigate to the page with file upload (use p1_browser_navigate)
2. Identify the file input element using selector or coordinates
3. Use this tool to upload files (native dialog is bypassed automatically)
4. Click submit button or form trigger to complete the upload

**Targeting the input element - TWO METHODS:**

METHOD 1 - CSS Selector (RECOMMENDED):
- Use "selector" parameter with CSS selector for the <input type="file"> element
- Examples: "input[type='file']", "#file-upload", ".upload-button input"
- More reliable than coordinates, works even if element is hidden/styled
- Example: {"filePaths": ["/Users/me/doc.pdf"], "selector": "input[type='file']"}

METHOD 2 - Coordinates (x, y):
- Find element position first with execute_javascript:
  document.querySelector("input[type='file']").getBoundingClientRect()
- Then provide x,y coordinates to this tool
- Example: {"filePaths": ["/Users/me/doc.pdf"], "x": 150, "y": 200}
- Less reliable if page scrolls or resizes

**File paths:**
- Must be ABSOLUTE paths (e.g., /Users/username/file.pdf on macOS, C:\\Users\\username\\file.pdf on Windows)
- Files must exist on the local filesystem
- Files must be actual files (not directories)
- For multiple file uploads: provide array of paths ["path1.pdf", "path2.jpg", "path3.png"]
- The tool validates all paths before attempting upload

**Complete example - Upload profile picture:**

Step 1: Navigate to profile page
{"url": "https://myapp.com/profile"}

Step 2: Upload profile photo (native file picker is bypassed)
{"filePaths": ["/Users/me/Pictures/avatar.jpg"], "selector": "#profile-photo-input"}

Step 3: Click save button
{"x": 300, "y": 500}

**Complete example - Multiple document upload:**

Step 1: Navigate to upload form
{"url": "https://forms.example.com/documents"}

Step 2: Upload multiple files at once
{"filePaths": ["/Users/me/Documents/resume.pdf", "/Users/me/Documents/coverletter.pdf"], "selector": "input[name='documents'][multiple]"}

Step 3: Fill description field
{"text": "Job application documents", "selector": "#description"}

Step 4: Submit form
{"selector": "button[type='submit']"}

**Troubleshooting:**
- "File does not exist" → Check file path is absolute and file exists
- "Element not found" → Verify selector with execute_javascript first: document.querySelector("your-selector")
- Upload seems to work but nothing happens → Some forms validate file types/sizes, check console logs with p1_browser_view_logs
- Multiple file inputs on page → Use specific selector with ID or unique class to target the right one

**Parameters:**
- filePaths (required): Array of absolute file paths
- selector (optional*): CSS selector for the file input element
- x, y (optional*): Coordinates of the file input element
  *Either selector OR (x, y) coordinates must be provided
- waitAfter (optional): Milliseconds to wait after upload (default: 300ms, increase for slow forms)
- browserId (optional): Browser instance identifier (default: "default")`;
  }

  get shortDescription(): string {
    return 'Upload files to file input elements';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web', 'File Upload'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return false; // File upload requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        filePaths: {
          type: 'array',
          description:
            'Array of absolute file paths to upload. For multiple file uploads, provide multiple paths.',
          items: {
            type: 'string',
          },
          minItems: 1,
        },
        x: {
          type: 'number',
          description:
            'X coordinate (pixels from left edge) of the file input element. Required if selector is not provided.',
        },
        y: {
          type: 'number',
          description:
            'Y coordinate (pixels from top edge) of the file input element. Required if selector is not provided.',
        },
        selector: {
          type: 'string',
          description:
            'CSS selector for the file input element (e.g., "input[type=\'file\']", "#upload-button"). Required if x,y coordinates are not provided.',
        },
        waitAfter: {
          type: 'number',
          description: 'Milliseconds to wait after setting files (for processing)',
          default: 300,
        },
      },
      required: ['filePaths'],
    };
  }

  validateArgs(args: any): void {
    if (!args.filePaths || !Array.isArray(args.filePaths)) {
      throw new Error('filePaths must be a non-empty array');
    }

    if (args.filePaths.length === 0) {
      throw new Error('filePaths array cannot be empty');
    }

    // Validate that either coordinates or selector is provided
    const hasCoordinates =
      typeof args.x === 'number' && args.x >= 0 && typeof args.y === 'number' && args.y >= 0;
    const hasSelector = typeof args.selector === 'string' && args.selector.trim().length > 0;

    if (!hasCoordinates && !hasSelector) {
      throw new Error(
        'Either x,y coordinates or a selector must be provided to locate the file input element'
      );
    }

    // Validate file paths
    for (const filePath of args.filePaths) {
      if (typeof filePath !== 'string' || filePath.trim().length === 0) {
        throw new Error('All file paths must be non-empty strings');
      }

      // Check if file path is absolute
      if (!path.isAbsolute(filePath)) {
        throw new Error(`File path must be absolute: ${filePath}`);
      }

      // Check if file exists
      if (!fs.existsSync(filePath)) {
        throw new Error(`File does not exist: ${filePath}`);
      }

      // Check if it's a file (not a directory)
      const stats = fs.statSync(filePath);
      if (!stats.isFile()) {
        throw new Error(`Path is not a file: ${filePath}`);
      }
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;

    try {
      const agentId = this.resolveAgentId(args, context);
      if (!agentId) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'Agent ID is required for browser operations. This should be provided automatically by the MCP server.',
            },
          ],
          isError: true,
        };
        return { result, skipAutomaticCapture: true };
      }

      const browserId = this.getBrowserId(args, context);
      const session = this.getSessionForAgent(agentId, browserId, context);
      if (!session) {
        const missingIdText = `No active browser session found for this agent with browserId "${browserId}". Run the navigate tool first to create one.`;
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ ${missingIdText} Use \`navigate\` to start a session before uploading files.`,
            },
          ],
          isError: true,
        };
        return { result, skipAutomaticCapture: true };
      }

      sessionId = session.sessionId;

      const fileCount = args.filePaths.length;
      const fileNameList = args.filePaths.map((p: string) => path.basename(p));
      const fileNames = fileNameList.join(', ');
      const uploadedFilesMessage = `Uploaded files ${this.formatFileListForMessage(fileNameList)}`;

      console.log(
        `📁 [SetInputFiles] Uploading ${fileCount} file(s): ${fileNames} (session: ${sessionId}, browserId: ${browserId})`
      );

      // Use coordinates or selector to locate and set files on the input element
      const hasCoordinates = typeof args.x === 'number' && typeof args.y === 'number';
      const hasSelector = typeof args.selector === 'string';

      let uploadResult: { success: boolean; method: string; element?: string };

      if (hasSelector) {
        // Use selector-based approach
        console.log(`📁 [SetInputFiles] Using selector: ${args.selector}`);
        const locator = session.page.locator(args.selector);
        await locator.setInputFiles(args.filePaths);
        uploadResult = { success: true, method: 'selector', element: args.selector };
      } else if (hasCoordinates) {
        // Use coordinate-based approach
        console.log(`📁 [SetInputFiles] Using coordinates: (${args.x}, ${args.y})`);

        // Find the element at the given coordinates
        const elementHandle = await session.page.evaluateHandle(
          ({ x, y }) => {
            const element = document.elementFromPoint(x, y);
            return element;
          },
          { x: args.x, y: args.y }
        );

        // Set files on the element
        await elementHandle.asElement()?.setInputFiles(args.filePaths);
        uploadResult = {
          success: true,
          method: 'coordinates',
          element: `(${args.x}, ${args.y})`,
        };
      } else {
        throw new Error('Either selector or coordinates must be provided');
      }

      // Wait for any processing
      const waitTime = args.waitAfter !== undefined ? args.waitAfter : 300;
      await session.page.waitForTimeout(waitTime);

      console.log(`✅ [SetInputFiles] Files uploaded successfully: ${fileNames}`);

      // Get page state after upload
      const title = await session.page.title();
      const currentUrl = session.page.url();

      // Generate minimal metadata without waiting for full capture
      const stats = this.browserService.getSessionStats(sessionId);
      const consoleErrorCount = session.consoleLogs.filter(log => log.type === 'error').length;
      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(sessionId, {
          url: currentUrl,
          title,
        });

      const baseText = `File upload successful

Files uploaded: ${fileCount}
File names: ${fileNames}
Method: ${uploadResult.method}${uploadResult.element ? ` (${uploadResult.element})` : ''}

Title: ${title}
URL: ${currentUrl}
Browser ID: ${browserId}

Monitoring:
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing

Session: ${metadata.sessionId}`;

      const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;

      const initiatedByUser = args?.initiatedBy === 'user';
      if (initiatedByUser) {
        metadata.source = 'user';
      } else if (!metadata.source) {
        metadata.source = 'automation';
      }
      const metadataRecord = metadata as unknown as Record<string, unknown>;
      metadataRecord.browserId = browserId;
      metadataRecord.filePaths = args.filePaths;
      metadataRecord.fileCount = fileCount;
      metadataRecord.uploadMethod = uploadResult.method;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: uploadedFilesMessage,
          },
          {
            type: 'text',
            text: contentText,
          },
        ],
        isError: false,
        metadata,
        _meta: {
          metadata,
          action: 'set_input_files',
          sessionId: metadata.sessionId,
          browserId,
          agentId: metadata.agentId,
          filePaths: args.filePaths,
          fileCount,
          fileNames: fileNameList,
          uploadMethod: uploadResult.method,
          url: currentUrl,
          title,
          timestamp: metadata.timestamp,
          humanReadableContent: metadata.humanReadableContent,
          // Full page text for analysis tools
          pageText: metadata.pageOverview?.pageText,
          // Summary stats
          stats: {
            consoleLogs: stats.consoleLogs,
            consoleErrors: consoleErrorCount,
            networkRequests: 'captured_via_tracing',
            viewport: metadata.pageOverview?.page?.viewport,
          },
          // Essential paths only
          paths: {
            sessionPath: metadata.paths.session.sessionPath,
            consoleLogsPath: metadata.consoleLogsPath,
            networkRequestsPath: metadata.networkRequestsPath,
            pageHtmlPath:
              metadata.paths.session.pageHtmlPath ?? metadata.paths.capture?.indexHtmlPath,
          },
          ...metadataRecord,
        },
      };

      // Build toolReason for file upload
      const toolReason = fileCount === 1 ? `Upload: ${fileNames[0]}` : `Upload ${fileCount} files`;

      const finalResult: CallToolResult = {
        ...result,
        _meta: {
          ...(result._meta ?? {}),
          toolReason,
          annotation: {
            type: 'file_upload',
            fileCount,
            files: fileNames,
            method: uploadResult.method,
          },
        },
      };

      // Annotate the browser live stream with the upload action
      const annotationAgentId = agentId ?? context?.agentId;
      const annotationSessionId = sessionId ?? context?.sessionId;
      if (annotationAgentId && annotationSessionId && browserId) {
        try {
          const streamControllerService = container.resolve(LiveStreamControllerService);
          const streamId = deriveBrowserStreamId(annotationSessionId, { browserId });
          await streamControllerService.annotateStreamAction({
            agentId: annotationAgentId,
            sessionId: annotationSessionId,
            streamId,
            streamType: 'browser',
            toolResult: finalResult,
          });
        } catch (error) {
          console.warn('⚠️  [SetInputFiles] Failed to annotate live stream:', error);
        }
      }

      return {
        result: finalResult,
        sessionId,
        captureUrl: currentUrl,
      };
    } catch (error) {
      console.error(`❌ [SetInputFiles] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error uploading files: ${error instanceof Error ? error.message : error}\nBrowser ID: ${this.getBrowserId(args, context)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'set_input_files',
          browserId: this.getBrowserId(args, context),
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }

  private formatFileListForMessage(fileNames: string[]): string {
    if (fileNames.length === 0) {
      return '';
    }

    if (fileNames.length === 1) {
      return fileNames[0];
    }

    if (fileNames.length === 2) {
      return `${fileNames[0]} and ${fileNames[1]}`;
    }

    const lastFile = fileNames[fileNames.length - 1];
    return `${fileNames.slice(0, -1).join(', ')}, and ${lastFile}`;
  }
}
