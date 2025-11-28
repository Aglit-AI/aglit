import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { URL } from 'url';
import { DesktopService } from '../../../../core/desktop-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';

/**
 * InstallApp tool - installs applications from DMG files
 */
export class InstallAppTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_install_app';
  }

  get name(): string {
    return 'p1_desktop_install_app';
  }

  get description(): string {
    return 'Install a macOS application from a DMG file or download URL. **IMPORTANT:** Use the browser to download the file first (ideally with the click tool rater than the file download tool as download links often have redirects). Only use this tool if the application is NOT already installed. First check if the app exists using `p1_desktop_list_applications`. This tool can: (1) Install from a local DMG file path, OR (2) Download a DMG from a URL and install it. Supports URLs (http/https), absolute paths, and paths with tilde (~) expansion. The tool mounts the DMG, copies the .app bundle to /Applications, and unmounts cleanly.';
  }

  get shortDescription(): string {
    return 'Install app from DMG or URL';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    // Require user approval for installing applications
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        dmgPath: {
          type: 'string',
          description:
            'DMG file path or download URL. Can be: (1) HTTP/HTTPS URL to download DMG (e.g., "https://download.gimp.org/pub/gimp/v3.0/macos/gimp-3.0.6-arm64.dmg"), (2) Local file path with ~ (e.g., "~/Downloads/MyApp.dmg"), or (3) Absolute path (e.g., "/Users/name/MyApp.dmg")',
        },
        appName: {
          type: 'string',
          description:
            'Optional: Specific .app name to install if the DMG contains multiple apps. If not provided, will install the first .app found.',
        },
      },
      required: ['dmgPath'],
    };
  }

  validateArgs(args: any): void {
    if (!args.dmgPath || typeof args.dmgPath !== 'string') {
      throw new Error('dmgPath is required and must be a string');
    }

    if (args.appName && typeof args.appName !== 'string') {
      throw new Error('appName must be a string when provided');
    }
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    let mountedVolume: string | null = null;
    let downloadedFile: string | null = null;
    let downloadedContentType: string | null | undefined = null;
    let downloadedSize = 0;
    let finalDownloadUrl: string | undefined;

    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const normalizedInput = this.normalizeDmgInput(args.dmgPath);
      let dmgPath: string;
      const requestedAppName: string | undefined = args.appName;

      // Check if input is a URL
      if (normalizedInput.kind === 'url') {
        const normalizedUrl = normalizedInput.value;
        if (normalizedUrl !== args.dmgPath) {
          console.log(`🌐 [InstallApp] Normalized DMG URL: ${normalizedUrl}`);
        }
        console.log(`🌐 [InstallApp] Downloading DMG from URL: ${normalizedUrl}`);

        try {
          const download = await this.downloadFile(normalizedUrl);
          dmgPath = download.path;
          downloadedContentType = download.contentType;
          downloadedSize = download.sizeBytes;
          finalDownloadUrl = download.finalUrl;
          downloadedFile = dmgPath;
          console.log(`✅ [InstallApp] Downloaded to: ${dmgPath}`);

          const validation = this.validateDownloadedDMG({
            path: dmgPath,
            contentType: downloadedContentType ?? undefined,
            sizeBytes: downloadedSize,
            sourceUrl: finalDownloadUrl ?? normalizedUrl,
          });
          if (!validation.ok) {
            if (fs.existsSync(dmgPath)) {
              fs.unlinkSync(dmgPath);
            }
            return this.formatErrorResult(validation.message, {
              url: args.dmgPath,
              finalUrl: finalDownloadUrl ?? undefined,
              contentType: downloadedContentType ?? undefined,
              sizeBytes: downloadedSize,
            });
          }
        } catch (error: any) {
          return this.formatErrorResult(
            `Failed to download DMG from URL: ${error.message}\n\n**Troubleshooting:**\n- Verify the URL is correct and accessible\n- Check your internet connection\n- The server may be temporarily unavailable`,
            { url: args.dmgPath, error: error.message }
          );
        }
      } else {
        dmgPath = this.expandPath(normalizedInput.value);
        console.log(`📦 [InstallApp] Starting installation from ${dmgPath}`);

        // Verify DMG file exists
        if (!fs.existsSync(dmgPath)) {
          return this.formatErrorResult(
            `DMG file not found at path: ${dmgPath}\n\nPlease verify the file exists and the path is correct.`,
            { dmgPath }
          );
        }
      }

      // Verify it's a DMG file
      const looksLikeDMG =
        dmgPath.toLowerCase().endsWith('.dmg') ||
        (downloadedContentType &&
          ['application/x-apple-diskimage', 'application/octet-stream'].includes(
            downloadedContentType.toLowerCase()
          ));
      if (!looksLikeDMG) {
        return this.formatErrorResult(
          `File must be a .dmg file. Provided: ${path.basename(dmgPath)} (${downloadedContentType ?? 'unknown content-type'})`,
          { dmgPath, contentType: downloadedContentType ?? undefined }
        );
      }

      // Mount the DMG
      console.log(`🔧 [InstallApp] Mounting DMG...`);
      const mountInfo = await this.mountDMG(dmgPath);
      mountedVolume = mountInfo.mountPoint;

      console.log(`✅ [InstallApp] Mounted at: ${mountInfo.mountPoint}`);

      // Find .app bundles in the mounted volume
      const appBundles = await this.findAppBundles(mountInfo.mountPoint);

      if (appBundles.length === 0) {
        return this.formatErrorResult(
          `No .app bundles found in DMG at ${mountInfo.mountPoint}\n\nThe DMG may not contain a standard macOS application.`,
          { dmgPath, mountPoint: mountInfo.mountPoint }
        );
      }

      // Select which app to install
      let appToInstall: string;
      if (requestedAppName) {
        const matchingApp = appBundles.find(
          app =>
            path.basename(app) === requestedAppName ||
            path.basename(app) === `${requestedAppName}.app`
        );

        if (!matchingApp) {
          return this.formatErrorResult(
            `App "${requestedAppName}" not found in DMG.\n\nAvailable apps: ${appBundles.map(a => path.basename(a)).join(', ')}`,
            { dmgPath, requestedAppName, availableApps: appBundles }
          );
        }

        appToInstall = matchingApp;
      } else if (appBundles.length > 1) {
        // Multiple apps found, use the first one but warn the user
        appToInstall = appBundles[0];
        console.log(
          `⚠️  [InstallApp] Multiple apps found, installing: ${path.basename(appToInstall)}. ` +
            `Available: ${appBundles.map(a => path.basename(a)).join(', ')}`
        );
      } else {
        appToInstall = appBundles[0];
      }

      const appName = path.basename(appToInstall);
      const destinationPath = `/Applications/${appName}`;

      console.log(`📋 [InstallApp] Installing ${appName} to /Applications`);

      // Check if app already exists
      const appExists = fs.existsSync(destinationPath);
      if (appExists) {
        console.log(
          `⚠️  [InstallApp] App already exists at ${destinationPath}, removing old version`
        );
        // Remove existing app
        await this.executeCommand(`rm -rf "${destinationPath}"`);
      }

      // Copy app to /Applications
      await this.executeCommand(`cp -RX "${appToInstall}" /Applications/`);

      console.log(`✅ [InstallApp] Successfully installed ${appName}`);

      // Unmount the DMG
      await this.unmountDMG(mountInfo.mountPoint);
      mountedVolume = null;

      const result = this.formatSuccessResult(
        `Successfully installed ${appName}\n\n` +
          `**Source:** ${path.basename(dmgPath)}\n` +
          `**Application:** ${appName}\n` +
          `**Installed to:** ${destinationPath}\n` +
          (appExists ? `**Previous version:** Replaced\n` : '') +
          `\n✅ Installation complete. The application is now available in /Applications.`,
        {
          dmgPath,
          appName,
          destinationPath,
          mountPoint: mountInfo.mountPoint,
          replaced: appExists,
          timestamp: new Date().toISOString(),
        }
      );

      return result;
    } catch (error: any) {
      console.error(`❌ [InstallApp] Error:`, error);

      // Ensure DMG is unmounted even on error
      if (mountedVolume) {
        try {
          await this.unmountDMG(mountedVolume);
        } catch (unmountError) {
          console.warn(`⚠️  [InstallApp] Failed to unmount DMG:`, unmountError);
        }
      }

      // Clean up downloaded file on error
      if (downloadedFile && fs.existsSync(downloadedFile)) {
        try {
          fs.unlinkSync(downloadedFile);
          console.log(`🧹 [InstallApp] Cleaned up downloaded file: ${downloadedFile}`);
        } catch (cleanupError) {
          console.warn(`⚠️  [InstallApp] Failed to cleanup downloaded file:`, cleanupError);
        }
      }

      let errorMessage = error.message || 'Installation failed';

      // Provide more helpful error messages for common issues
      if (
        errorMessage.includes('Permission denied') ||
        errorMessage.includes('Operation not permitted')
      ) {
        errorMessage = `Installation failed due to insufficient permissions.\n\n**Troubleshooting:**\n- Make sure Aglit has Full Disk Access in System Settings > Privacy & Security\n- The installer may require administrator privileges\n- Try running the installation manually`;
      } else if (errorMessage.includes('No space left on device')) {
        errorMessage = `Installation failed: Not enough disk space available.\n\n**Troubleshooting:**\n- Free up space on your disk\n- Check /Applications folder for space`;
      } else if (errorMessage.includes('resource busy')) {
        errorMessage = `Installation failed: DMG or application is in use.\n\n**Troubleshooting:**\n- Close the application if it's running\n- Try unmounting any mounted DMG volumes manually`;
      }

      return this.formatErrorResult(errorMessage, {
        dmgPath: args.dmgPath,
        appName: args.appName,
        mountedVolume,
      });
    }
  }

  /**
   * Expand tilde and environment variables in path
   */
  private expandPath(filePath: string): string {
    if (filePath.startsWith('~')) {
      const homeDir = process.env.HOME || process.env.USERPROFILE || '';
      return path.join(homeDir, filePath.slice(1));
    }
    return filePath;
  }

  /**
   * Mount a DMG file and return mount information
   */
  private async mountDMG(dmgPath: string): Promise<{ mountPoint: string; deviceNode: string }> {
    try {
      // Use hdiutil to mount the DMG
      const { stdout } = await this.executeCommand(
        `hdiutil attach "${dmgPath}" -nobrowse -readonly`
      );

      // Parse the output to find the mount point
      // Output format: /dev/diskXsY    Apple_HFS    /Volumes/AppName
      const lines = stdout.trim().split('\n');
      const lastLine = lines[lines.length - 1];
      const parts = lastLine
        .split('\t')
        .map(p => p.trim())
        .filter(Boolean);

      if (parts.length < 2) {
        throw new Error('Failed to parse DMG mount information');
      }

      const deviceNode = parts[0];
      const mountPoint = parts[parts.length - 1];

      if (!mountPoint || !mountPoint.startsWith('/Volumes/')) {
        throw new Error(`Unexpected mount point: ${mountPoint}`);
      }

      return { mountPoint, deviceNode };
    } catch (error: any) {
      throw new Error(`Failed to mount DMG: ${error.message}`);
    }
  }

  /**
   * Unmount a DMG volume
   */
  private async unmountDMG(mountPoint: string): Promise<void> {
    try {
      console.log(`🔧 [InstallApp] Unmounting ${mountPoint}...`);
      await this.executeCommand(`hdiutil detach "${mountPoint}" -quiet`);
      console.log(`✅ [InstallApp] Unmounted successfully`);
    } catch (error: any) {
      console.warn(`⚠️  [InstallApp] Failed to unmount ${mountPoint}:`, error.message);
      // Try force unmount
      try {
        await this.executeCommand(`hdiutil detach "${mountPoint}" -force`);
        console.log(`✅ [InstallApp] Force unmounted successfully`);
      } catch (forceError: any) {
        throw new Error(`Failed to unmount DMG: ${forceError.message}`);
      }
    }
  }

  /**
   * Find all .app bundles in a directory
   */
  private async findAppBundles(mountPoint: string): Promise<string[]> {
    try {
      const entries = await fs.promises.readdir(mountPoint, { withFileTypes: true });

      const appBundles: string[] = [];

      for (const entry of entries) {
        // Skip hidden files and common non-app directories
        if (
          entry.name.startsWith('.') ||
          entry.name === 'Applications' ||
          entry.name === '.background' ||
          entry.name === '.DS_Store'
        ) {
          continue;
        }

        const fullPath = path.join(mountPoint, entry.name);

        // Check if it's a .app bundle
        if (entry.name.endsWith('.app') && entry.isDirectory()) {
          appBundles.push(fullPath);
        }
      }

      return appBundles;
    } catch (error: any) {
      throw new Error(`Failed to scan mounted volume: ${error.message}`);
    }
  }

  /**
   * Check if a string is a URL
   */
  private isURL(str: string): boolean {
    try {
      const url = new URL(str);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /**
   * Download a file from a URL to a temporary location
   */
  private async downloadFile(
    url: string,
    redirectDepth = 0
  ): Promise<{ path: string; contentType?: string | null; sizeBytes: number; finalUrl: string }> {
    const MAX_REDIRECTS = 5;
    return new Promise((resolve, reject) => {
      try {
        const parsedUrl = new URL(url);
        const fileName = path.basename(parsedUrl.pathname) || 'download.dmg';
        const tempDir = process.env.TMPDIR || process.env.TEMP || '/tmp';
        const outputPath = path.join(
          tempDir,
          `aglit-install-${Date.now()}-${fileName || 'download.dmg'}`
        );

        console.log(`⬇️  [InstallApp] Downloading to: ${outputPath}`);

        const file = fs.createWriteStream(outputPath);
        const protocol = parsedUrl.protocol === 'https:' ? https : http;

        const request = protocol.get(
          {
            ...parsedUrl,
            headers: {
              'User-Agent': 'Aglit-InstallApp/1.0',
            },
          },
          response => {
            // Handle redirects
            if (
              response.statusCode === 301 ||
              response.statusCode === 302 ||
              response.statusCode === 303 ||
              response.statusCode === 307 ||
              response.statusCode === 308
            ) {
              const redirectUrl = response.headers.location;
              if (!redirectUrl) {
                reject(new Error('Redirect without location header'));
                return;
              }

              const resolvedRedirect = new URL(redirectUrl, url).toString();
              console.log(`🔀 [InstallApp] Following redirect to: ${resolvedRedirect}`);
              file.close();
              fs.unlinkSync(outputPath);

              if (redirectDepth >= MAX_REDIRECTS) {
                reject(new Error('Too many redirects'));
                return;
              }

              // Follow redirect
              this.downloadFile(resolvedRedirect, redirectDepth + 1)
                .then(resolve)
                .catch(reject);
              return;
            }

            if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
              file.close();
              fs.unlinkSync(outputPath);
              reject(
                new Error(
                  `Failed to download: HTTP ${response.statusCode}${response.statusMessage ? ` ${response.statusMessage}` : ''}`
                )
              );
              return;
            }

            const totalSize = parseInt(response.headers['content-length'] || '0', 10);
            let downloadedSize = 0;
            let lastLoggedPercent = 0;

            response.on('data', chunk => {
              downloadedSize += chunk.length;

              // Log progress every 10%
              if (totalSize > 0) {
                const percent = Math.floor((downloadedSize / totalSize) * 100);
                if (percent >= lastLoggedPercent + 10) {
                  console.log(
                    `📊 [InstallApp] Download progress: ${percent}% (${this.formatBytes(downloadedSize)} / ${this.formatBytes(totalSize)})`
                  );
                  lastLoggedPercent = percent;
                }
              }
            });

            response.pipe(file);

            file.on('finish', () => {
              file.close();
              console.log(`✅ [InstallApp] Download complete: ${this.formatBytes(downloadedSize)}`);
              resolve({
                path: outputPath,
                contentType: response.headers['content-type'] || null,
                sizeBytes: downloadedSize,
                finalUrl: url,
              });
            });
          }
        );

        request.on('error', err => {
          file.close();
          if (fs.existsSync(outputPath)) {
            fs.unlinkSync(outputPath);
          }
          reject(new Error(`Download failed: ${err.message}`));
        });

        file.on('error', err => {
          file.close();
          if (fs.existsSync(outputPath)) {
            fs.unlinkSync(outputPath);
          }
          reject(new Error(`File write failed: ${err.message}`));
        });

        // Set timeout for the request
        request.setTimeout(300000, () => {
          // 5 minutes
          request.destroy();
          file.close();
          if (fs.existsSync(outputPath)) {
            fs.unlinkSync(outputPath);
          }
          reject(new Error('Download timeout after 5 minutes'));
        });
      } catch (error: any) {
        reject(new Error(`Failed to initiate download: ${error.message}`));
      }
    });
  }

  /**
   * Format bytes to human-readable string
   */
  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';

    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
  }

  private validateDownloadedDMG(params: {
    path: string;
    contentType?: string;
    sizeBytes: number;
    sourceUrl: string;
  }): { ok: boolean; message: string } {
    const { path: filePath, contentType, sizeBytes, sourceUrl } = params;

    const sizeLabel = this.formatBytes(sizeBytes);
    const contentTypeLabel = contentType ?? 'unknown';

    // DMGs are typically large; a very small file is likely an HTML error page
    if (sizeBytes > 0 && sizeBytes < 500_000) {
      return {
        ok: false,
        message: `Downloaded file is too small to be a DMG (${sizeLabel}, content-type: ${contentTypeLabel}). The server may have returned an HTML page instead of the installer.\n\nSource: ${sourceUrl}`,
      };
    }

    // Reject obvious non-DMG content types
    if (
      contentType &&
      (contentType.toLowerCase().includes('text/html') ||
        contentType.toLowerCase().startsWith('text/'))
    ) {
      return {
        ok: false,
        message: `Downloaded file is not a DMG (received ${contentTypeLabel}, ${sizeLabel}). The URL likely returned an HTML page instead of the installer.\n\nSource: ${sourceUrl}`,
      };
    }

    // Basic magic sniff to avoid mounting HTML/error pages
    try {
      const buffer = fs.readFileSync(filePath);
      const header = buffer.slice(0, 512).toString('utf8');
      const lowered = header.toLowerCase();
      if (
        lowered.includes('<html') ||
        lowered.includes('<!doctype') ||
        lowered.includes('not found')
      ) {
        return {
          ok: false,
          message: `Downloaded content looks like HTML, not a DMG (size ${sizeLabel}, content-type: ${contentTypeLabel}).\n\nSource: ${sourceUrl}`,
        };
      }
    } catch {
      // If we can't read, fall through to allow mounting attempt
    }

    return { ok: true, message: '' };
  }

  private normalizeDmgInput(
    value: string
  ): { kind: 'url'; value: string } | { kind: 'path'; value: string } {
    const trimmed = value.trim();
    if (this.isURL(trimmed)) {
      return { kind: 'url', value: this.normalizeDmgUrl(trimmed) };
    }
    return { kind: 'path', value: this.normalizeLocalDmgPath(trimmed) };
  }

  private normalizeDmgUrl(url: string): string {
    try {
      const parsed = new URL(url);
      if (parsed.pathname.toLowerCase().endsWith('.dmg/')) {
        parsed.pathname = parsed.pathname.replace(/\/+$/, '');
        return parsed.toString();
      }
      return url;
    } catch {
      return url;
    }
  }

  private normalizeLocalDmgPath(pathStr: string): string {
    if (pathStr.toLowerCase().endsWith('.dmg/')) {
      return pathStr.replace(/\/+$/, '');
    }
    return pathStr;
  }
}
