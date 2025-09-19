import { CallToolResult } from '@aglit-ai/types';
import { BrowserSession } from '../types';
import { BaseBrowserTool } from '../base-browser-tool';
import * as path from 'path';
import * as fs from 'fs';
import sharp from 'sharp';
import { StorageManager } from '../../../../services/storage-manager';

/**
 * Timeout wrapper for operations that might hang
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => {
        reject(new Error(`${operation} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    })
  ]);
}

/**
 * Browse website tool that automatically records all browser activity to session folder
 */
export class BrowseWebsiteTool extends BaseBrowserTool {
  private storageManager: StorageManager;

  constructor() {
    super();
    this.storageManager = new StorageManager();
  }

  get id(): string {
    return 'browse_website';
  }

  get name(): string {
    return 'Browse Website';
  }

  get description(): string {
    return 'Navigate to a website and automatically capture all assets (HTML, CSS, JS, images, network requests, console logs) to a session folder for analysis. All subsequent browser activity is continuously recorded.';
  }

  get suggestedTimeout(): number {
    return 10000; // 10 seconds for full capture
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'The URL to navigate to and capture'
        },
        sessionId: {
          type: 'string',
          description: 'Optional session ID to reuse existing session. If not provided, generates unique session ID.'
        },
        profileMode: {
          type: 'string',
          enum: ['existing', 'dedicated', 'isolated'],
          description: 'Profile mode: "existing" copies complete Chrome profile data, "dedicated" creates persistent automation profile, "isolated" creates temporary session',
          default: 'existing'
        },
        run_in_background: {
          type: 'boolean',
          description: 'Whether to run this tool in the background. Recommended for potentially slow navigation.'
        },
        timeout_ms: {
          type: 'number',
          description: 'Timeout in milliseconds (defaults to 10 seconds for capture)'
        },
        process_id: {
          type: 'string',
          description: 'Optional custom process ID for tracking this background execution'
        },
        headless: {
          type: 'boolean',
          description: 'Run browser in headless mode (recommended for most tasks unless debugging)',
          default: true
        },
        browserProfile: {
          type: 'string',
          description: 'ID of the managed browser profile to use. If provided, uses the configured profile with its network access controls and persistent data.'
        }
      },
      required: ['url']
    };
  }

  private getSessionFolderPath(sessionId: string): string {
    const userData = this.storageManager.getPath('userData');
    return path.join(userData, 'browser-sessions', sessionId);
  }

  private getCaptureNumber(sessionPath: string): string {
    const capturesPath = path.join(sessionPath, 'captures');
    if (!fs.existsSync(capturesPath)) {
      return '001';
    }

    const captures = fs.readdirSync(capturesPath)
      .filter(name => name.match(/^\d{3}-/))
      .sort();

    if (captures.length === 0) {
      return '001';
    }

    const lastNumber = parseInt(captures[captures.length - 1].substring(0, 3));
    return String(lastNumber + 1).padStart(3, '0');
  }

  private sanitizeUrlForFilename(url: string): string {
    try {
      const urlObj = new URL(url);
      let filename = urlObj.hostname;
      if (urlObj.pathname && urlObj.pathname !== '/') {
        filename += urlObj.pathname.replace(/\//g, '-');
      }
      return filename.replace(/[^a-zA-Z0-9.-]/g, '');
    } catch {
      return url.replace(/[^a-zA-Z0-9.-]/g, '');
    }
  }

  private async createCaptureFolder(sessionId: string, url: string): Promise<string> {
    const sessionPath = this.getSessionFolderPath(sessionId);
    const captureNumber = this.getCaptureNumber(sessionPath);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
    const sanitizedUrl = this.sanitizeUrlForFilename(url);

    const captureFolderName = `${captureNumber}-${timestamp}-${sanitizedUrl}`;
    const capturePath = path.join(sessionPath, 'captures', captureFolderName);

    // Ensure all necessary directories exist
    fs.mkdirSync(capturePath, { recursive: true });
    fs.mkdirSync(path.join(capturePath, 'network-requests'), { recursive: true });
    fs.mkdirSync(path.join(capturePath, 'styles'), { recursive: true });
    fs.mkdirSync(path.join(capturePath, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(capturePath, 'images'), { recursive: true });
    fs.mkdirSync(path.join(capturePath, 'resources'), { recursive: true });

    return capturePath;
  }

  private async saveNetworkRequests(session: BrowserSession, capturePath: string): Promise<void> {
    const networkPath = path.join(capturePath, 'network-requests');
    const requestsSummary: any[] = [];

    // Process each network log entry
    for (let i = 0; i < session.networkLogs.length; i++) {
      const log = session.networkLogs[i];
      const filename = `${String(i + 1).padStart(3, '0')}-${log.method}-${this.sanitizeUrlForFilename(log.url)}.txt`;
      const filePath = path.join(networkPath, filename);

      // Create detailed request/response file
      const content = [
        `=== REQUEST ===`,
        `URL: ${log.url}`,
        `Method: ${log.method}`,
        `Resource Type: ${log.resourceType}`,
        `Timestamp: ${new Date(log.timestamp).toISOString()}`,
        ``,
        `--- Request Headers ---`,
        JSON.stringify(log.requestHeaders, null, 2),
        ``,
        `--- Request Body ---`,
        log.requestBody || '(no body)',
        ``,
        `=== RESPONSE ===`,
        `Status: ${log.status || 'pending'}`,
        ``,
        `--- Response Headers ---`,
        JSON.stringify(log.responseHeaders || {}, null, 2),
        ``,
        `--- Response Body ---`,
        log.responseBody || '(no body)',
        ``,
        `--- Metadata ---`,
        `Size: ${log.size || 'unknown'} bytes`,
        `ID: ${log.id}`
      ].join('\n');

      fs.writeFileSync(filePath, content, 'utf-8');

      // Add to summary
      requestsSummary.push({
        sequence: i + 1,
        filename,
        url: log.url,
        method: log.method,
        status: log.status,
        resourceType: log.resourceType,
        timestamp: log.timestamp,
        size: log.size
      });
    }

    // Save requests summary index
    fs.writeFileSync(
      path.join(networkPath, 'requests-summary.json'),
      JSON.stringify(requestsSummary, null, 2),
      'utf-8'
    );
  }

  private async savePageAssets(session: BrowserSession, capturePath: string): Promise<void> {
    try {
      // Save current HTML
      const html = await withTimeout(session.page.content(), 5000, 'HTML content extraction');
      fs.writeFileSync(path.join(capturePath, 'index.html'), html, 'utf-8');

      // Extract and save CSS files using a separate page to avoid navigation issues
      const cssLinks = await session.page.$$eval('link[rel="stylesheet"]', links =>
        links.map((link: any) => ({ href: link.href, media: link.media || 'all' }))
      );

      console.log(`📄 [BrowserCapture] Found ${cssLinks.length} CSS files to capture`);

      for (let i = 0; i < cssLinks.length; i++) {
        try {
          // Create a new page for fetching assets to avoid navigating away from main page
          const assetPage = await session.context.newPage();

          try {
            const response = await assetPage.goto(cssLinks[i].href, {
              waitUntil: 'domcontentloaded',
              timeout: 5000
            });

            if (response && response.ok()) {
              const css = await response.text();
              const filename = `${String(i + 1).padStart(2, '0')}-${this.sanitizeUrlForFilename(cssLinks[i].href)}.css`;
              fs.writeFileSync(path.join(capturePath, 'styles', filename), css, 'utf-8');
              console.log(`✅ [BrowserCapture] Saved CSS: ${filename}`);
            } else {
              console.warn(`⚠️ [BrowserCapture] Failed to fetch CSS (${response?.status()}): ${cssLinks[i].href}`);
            }
          } finally {
            await assetPage.close();
          }
        } catch (error) {
          console.warn(`⚠️ [BrowserCapture] Failed to save CSS: ${cssLinks[i].href}`, error);
        }
      }

      // Extract and save inline styles
      const inlineStyles = await session.page.$$eval('style', styles =>
        styles.map((style: any, index: number) => ({ content: style.innerHTML, index }))
      );

      console.log(`📄 [BrowserCapture] Found ${inlineStyles.length} inline styles to capture`);

      for (const style of inlineStyles) {
        const filename = `inline-${String(style.index + 1).padStart(2, '0')}.css`;
        fs.writeFileSync(path.join(capturePath, 'styles', filename), style.content, 'utf-8');
      }

      // Extract and save JavaScript files using separate pages
      const scriptSrcs = await session.page.$$eval('script[src]', scripts =>
        scripts.map((script: any) => script.src).filter(Boolean)
      );

      console.log(`📄 [BrowserCapture] Found ${scriptSrcs.length} JavaScript files to capture`);

      for (let i = 0; i < scriptSrcs.length; i++) {
        try {
          // Create a new page for fetching assets
          const assetPage = await session.context.newPage();

          try {
            const response = await assetPage.goto(scriptSrcs[i], {
              waitUntil: 'domcontentloaded',
              timeout: 5000
            });

            if (response && response.ok()) {
              const js = await response.text();
              const filename = `${String(i + 1).padStart(2, '0')}-${this.sanitizeUrlForFilename(scriptSrcs[i])}.js`;
              fs.writeFileSync(path.join(capturePath, 'scripts', filename), js, 'utf-8');
              console.log(`✅ [BrowserCapture] Saved JS: ${filename}`);
            } else {
              console.warn(`⚠️ [BrowserCapture] Failed to fetch JS (${response?.status()}): ${scriptSrcs[i]}`);
            }
          } finally {
            await assetPage.close();
          }
        } catch (error) {
          console.warn(`⚠️ [BrowserCapture] Failed to save script: ${scriptSrcs[i]}`, error);
        }
      }

      // Extract and save inline scripts
      const inlineScripts = await session.page.$$eval('script:not([src])', scripts =>
        scripts.map((script: any, index: number) => ({ content: script.innerHTML, index }))
      );

      console.log(`📄 [BrowserCapture] Found ${inlineScripts.length} inline scripts to capture`);

      for (const script of inlineScripts) {
        const filename = `inline-${String(script.index + 1).padStart(2, '0')}.js`;
        fs.writeFileSync(path.join(capturePath, 'scripts', filename), script.content, 'utf-8');
      }

      // Capture images
      await this.saveImageAssets(session, capturePath);

    } catch (error) {
      console.warn(`⚠️ [BrowserCapture] Asset extraction had issues:`, error);
    }
  }

  private async saveImageAssets(session: BrowserSession, capturePath: string): Promise<void> {
    try {
      // Extract all image sources
      const imageSrcs = await session.page.$$eval('img', imgs =>
        imgs.map((img: any) => ({
          src: img.src,
          alt: img.alt || '',
          width: img.width || 0,
          height: img.height || 0
        })).filter(img => img.src && !img.src.startsWith('data:'))
      );

      console.log(`📄 [BrowserCapture] Found ${imageSrcs.length} images to capture`);

      // Create images summary
      const imagesSummary = [];

      for (let i = 0; i < Math.min(imageSrcs.length, 20); i++) { // Limit to 20 images to avoid excessive downloading
        try {
          const imageInfo = imageSrcs[i];
          const assetPage = await session.context.newPage();

          try {
            const response = await assetPage.goto(imageInfo.src, {
              waitUntil: 'domcontentloaded',
              timeout: 5000
            });

            if (response && response.ok()) {
              const buffer = await response.body();
              const extension = this.getImageExtension(imageInfo.src, response.headers()['content-type']);
              const filename = `${String(i + 1).padStart(2, '0')}-${this.sanitizeUrlForFilename(imageInfo.src)}${extension}`;

              fs.writeFileSync(path.join(capturePath, 'images', filename), buffer);

              imagesSummary.push({
                filename,
                originalUrl: imageInfo.src,
                alt: imageInfo.alt,
                dimensions: `${imageInfo.width}x${imageInfo.height}`,
                size: buffer.length
              });

              console.log(`✅ [BrowserCapture] Saved image: ${filename}`);
            }
          } finally {
            await assetPage.close();
          }
        } catch (error) {
          console.warn(`⚠️ [BrowserCapture] Failed to save image: ${imageSrcs[i].src}`, error);
        }
      }

      // Save images summary
      fs.writeFileSync(
        path.join(capturePath, 'images', 'images-summary.json'),
        JSON.stringify(imagesSummary, null, 2),
        'utf-8'
      );

    } catch (error) {
      console.warn(`⚠️ [BrowserCapture] Image extraction had issues:`, error);
    }
  }

  private getImageExtension(url: string, contentType?: string): string {
    if (contentType) {
      if (contentType.includes('jpeg') || contentType.includes('jpg')) return '.jpg';
      if (contentType.includes('png')) return '.png';
      if (contentType.includes('gif')) return '.gif';
      if (contentType.includes('webp')) return '.webp';
      if (contentType.includes('svg')) return '.svg';
    }

    // Fallback to URL extension
    const urlLower = url.toLowerCase();
    if (urlLower.includes('.jpg') || urlLower.includes('.jpeg')) return '.jpg';
    if (urlLower.includes('.png')) return '.png';
    if (urlLower.includes('.gif')) return '.gif';
    if (urlLower.includes('.webp')) return '.webp';
    if (urlLower.includes('.svg')) return '.svg';

    return '.jpg'; // Default fallback
  }

  private async saveConsoleLogs(session: BrowserSession, capturePath: string): Promise<void> {
    const consoleLogs = session.consoleLogs.map(log => ({
      timestamp: new Date(log.timestamp).toISOString(),
      type: log.type,
      text: log.text,
      location: log.location,
      args: log.args
    }));

    fs.writeFileSync(
      path.join(capturePath, 'console-logs.json'),
      JSON.stringify(consoleLogs, null, 2),
      'utf-8'
    );
  }

  private async savePageMetadata(session: BrowserSession, capturePath: string, url: string): Promise<void> {
    try {
      const title = await withTimeout(session.page.title(), 3000, 'Page title');
      const currentUrl = session.page.url();

      const metadata = {
        originalUrl: url,
        finalUrl: currentUrl,
        title,
        captureTime: new Date().toISOString(),
        sessionId: session.sessionId,
        networkRequestsCount: session.networkLogs.length,
        consoleLogsCount: session.consoleLogs.length
      };

      fs.writeFileSync(
        path.join(capturePath, 'page-metadata.json'),
        JSON.stringify(metadata, null, 2),
        'utf-8'
      );
    } catch (error) {
      console.warn(`⚠️ [BrowserCapture] Failed to save metadata:`, error);
    }
  }

  private async updateSessionHistory(sessionPath: string, url: string, capturePath: string): Promise<void> {
    const historyFile = path.join(sessionPath, 'session-history.json');
    let history: any = { captures: [], startTime: new Date().toISOString() };

    if (fs.existsSync(historyFile)) {
      try {
        history = JSON.parse(fs.readFileSync(historyFile, 'utf-8'));
      } catch (error) {
        console.warn(`⚠️ [BrowserCapture] Failed to read session history:`, error);
      }
    }

    history.captures.push({
      url,
      timestamp: new Date().toISOString(),
      capturePath: path.basename(capturePath)
    });

    fs.writeFileSync(historyFile, JSON.stringify(history, null, 2), 'utf-8');
  }

  private async generateClaudeAnalysisGuide(sessionPath: string): Promise<void> {
    const claudeMdPath = path.join(sessionPath, 'claude.md');

    // Only generate if it doesn't exist (first capture in session)
    if (fs.existsSync(claudeMdPath)) {
      return;
    }

    const guide = `# Browser Session Analysis Guide

## Overview
This folder contains a complete capture of browser session activity including all page assets, network requests, and console logs.

## Folder Structure

### captures/
Each subfolder represents a page navigation with timestamp and URL:
- \`index.html\` - Complete rendered HTML of the page
- \`network-requests/\` - Individual files for each HTTP request/response
- \`console-logs.json\` - Browser console output for this page
- \`styles/\` - All CSS files (external and inline)
- \`scripts/\` - All JavaScript files (external and inline)
- \`images/\` - Referenced images and media
- \`resources/\` - Other assets (fonts, etc.)
- \`page-metadata.json\` - Page information and capture stats

### session-history.json
Timeline of all page navigations in this session with timestamps.

## Analysis Priorities

### 1. User Journey Analysis
- Check \`session-history.json\` for navigation timeline
- Compare page captures to understand user flow
- Look for patterns in page transitions

### 2. Network Activity Investigation
- Search \`network-requests/\` folders for specific API calls
- Check \`requests-summary.json\` files for quick overview
- Look for authentication flows, data submissions

### 3. Content and Functionality Analysis
- Examine \`index.html\` files for page structure
- Review \`scripts/\` for client-side functionality
- Check \`styles/\` for design patterns

### 4. Debugging and Issues
- Review \`console-logs.json\` for errors and warnings
- Look for failed network requests in network logs
- Check for JavaScript errors or performance issues

## Search Tips

Use Claude Code's search tools to find specific information:
- \`grep -r "api/login" network-requests/\` - Find login API calls
- \`grep -r "error" */console-logs.json\` - Find console errors
- \`find . -name "*.css" -exec grep "color" {} +\` - Find style patterns

## Common Analysis Tasks

1. **Authentication Flow**: Look for login forms, auth tokens in network requests
2. **API Usage**: Search network requests for REST endpoints and GraphQL queries
3. **Error Investigation**: Check console logs and failed network requests
4. **Performance Analysis**: Review request timings and resource sizes
5. **Content Changes**: Compare HTML across different captures

Remember: This data persists until the browser session is closed. Use it to understand the complete context of the user's browsing activity.
`;

    fs.writeFileSync(claudeMdPath, guide, 'utf-8');
  }

  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    const userTimeout = args.timeout_ms;
    const overallTimeout = userTimeout || this.suggestedTimeout;

    console.log(`🌐 [BrowserCapture] Starting navigation and capture with ${overallTimeout}ms timeout`);

    try {
      return await withTimeout(this.executeCapture(session, args), overallTimeout, 'Browser capture');
    } catch (error) {
      console.error(`❌ [BrowserCapture] Capture failed for: ${args.url}`, error);
      return this.handleExecutionError(error, {
        url: args.url,
        operation: `browser_capture_with_timeout_${overallTimeout}ms`,
        sessionId: session.sessionId
      });
    }
  }

  private async executeCapture(session: BrowserSession, args: any): Promise<CallToolResult> {
    try {
      console.log(`🌐 [BrowserCapture] Navigating to: ${args.url}`);

      // Navigate to the page
      await session.page.goto(args.url, {
        waitUntil: 'domcontentloaded',
        timeout: 5000
      });

      // Wait a bit for dynamic content to load
      await session.page.waitForTimeout(2000);

      console.log(`✅ [BrowserCapture] Navigation completed, starting asset capture`);

      // Create capture folder structure
      const capturePath = await this.createCaptureFolder(session.sessionId, args.url);
      const sessionPath = this.getSessionFolderPath(session.sessionId);

      // Capture all assets in parallel where possible
      await Promise.all([
        this.saveNetworkRequests(session, capturePath),
        this.saveConsoleLogs(session, capturePath),
        this.savePageMetadata(session, capturePath, args.url),
        this.savePageAssets(session, capturePath) // This one might take longer
      ]);

      // Update session tracking
      await this.updateSessionHistory(sessionPath, args.url, capturePath);
      await this.generateClaudeAnalysisGuide(sessionPath);

      const title = await withTimeout(session.page.title(), 3000, 'Page title').catch(() => 'Unknown');
      const currentUrl = session.page.url();

      console.log(`✅ [BrowserCapture] Capture completed: ${path.basename(capturePath)}`);

      return {
        content: [{
          type: 'text',
          text: `🎯 Browser capture completed successfully!\n\n**Page**: ${title}\n**URL**: ${currentUrl}\n**Session**: ${session.sessionId}\n\n**Captured Assets**:\n- Complete HTML content\n- ${session.networkLogs.length} network requests\n- ${session.consoleLogs.length} console logs\n- All CSS and JavaScript files\n- Page metadata and timestamps\n\n**Session Folder**: \`${sessionPath}\`\n\nAll browser activity will continue to be recorded automatically. Use \`browser_analysis\` to analyze the captured data.`
        }],
        isError: false,
        _meta: {
          sessionId: session.sessionId,
          sessionPath,
          capturePath,
          captureFolder: path.basename(capturePath),
          networkRequestsCount: session.networkLogs.length,
          consoleLogsCount: session.consoleLogs.length
        }
      };

    } catch (error) {
      return this.handleExecutionError(error, {
        url: args.url,
        operation: 'browser_capture',
        sessionId: session.sessionId
      });
    }
  }
}