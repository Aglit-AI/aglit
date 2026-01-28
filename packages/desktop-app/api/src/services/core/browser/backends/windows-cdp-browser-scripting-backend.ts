/**
 * WindowsCDPBrowserScriptingBackend
 *
 * Implements IBrowserScriptingBackend using Chrome DevTools Protocol (CDP)
 * to control Chrome and Edge on Windows. Firefox and Safari are not supported
 * on Windows via this backend.
 *
 * CDP requires the browser to be launched with --remote-debugging-port=<port>.
 * This backend auto-detects running browsers on known debug ports and can
 * relaunch them with the flag if needed.
 */

import { exec, execSync, spawn } from 'child_process';
import * as http from 'http';
import * as path from 'path';
import { promisify } from 'util';
import type { IBrowserScriptingBackend, SupportedBrowserType } from '../browser-scripting-backend';

const execAsync = promisify(exec);

// ─── CDP Port & Executable Configuration ──────────────────────────────────────

const CDP_PORTS: Partial<Record<SupportedBrowserType, number>> = {
  chrome: 9222,
  edge: 9223,
};

const BROWSER_EXECUTABLES: Partial<Record<SupportedBrowserType, string[]>> = {
  chrome: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  ],
  edge: [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
};

const BROWSER_APP_NAMES: Partial<Record<SupportedBrowserType, string>> = {
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
};

const BROWSER_EXE_NAMES: Partial<Record<SupportedBrowserType, string>> = {
  chrome: 'chrome.exe',
  edge: 'msedge.exe',
};

// ─── CDP HTTP helpers ─────────────────────────────────────────────────────────

interface CDPTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
  devtoolsFrontendUrl?: string;
}

function cdpRequest<T = any>(
  port: number,
  path: string,
  timeoutMs = 5000,
  method: 'GET' | 'PUT' = 'GET'
): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, timeout: timeoutMs },
      res => {
        let body = '';
        res.on('data', chunk => (body += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body) as T);
          } catch {
            reject(new Error(`CDP: invalid JSON from ${path}: ${body.slice(0, 200)}`));
          }
        });
      }
    );
    req.on('error', err =>
      reject(new Error(`CDP: connection to port ${port} failed: ${err.message}`))
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`CDP: request to port ${port}${path} timed out`));
    });
    req.end();
  });
}

function cdpPut(port: number, path: string, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method: 'PUT', timeout: timeoutMs },
      res => {
        let body = '';
        res.on('data', chunk => (body += chunk));
        res.on('end', () => resolve(body));
      }
    );
    req.on('error', err => reject(err));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('CDP PUT timed out'));
    });
    req.end();
  });
}

// ─── CDP WebSocket command execution ──────────────────────────────────────────

let wsCommandId = 1;

function cdpWebSocketCommand(
  wsUrl: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15000
): Promise<any> {
  // Use Node.js built-in WebSocket (available in Electron's Node)
  // Fall back to ws module if native WebSocket is not available
  return new Promise((resolve, reject) => {
    const id = wsCommandId++;
    let WebSocketImpl: any;
    try {
      // Node 21+ / Electron has global WebSocket
      WebSocketImpl = (globalThis as any).WebSocket || require('ws');
    } catch {
      reject(new Error('WebSocket not available — install ws or use Node 21+'));
      return;
    }

    const ws = new WebSocketImpl(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`CDP WebSocket command ${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    ws.onopen = () => {
      ws.send(JSON.stringify({ id, method, params }));
    };

    ws.onmessage = (event: any) => {
      try {
        const data = typeof event.data === 'string' ? event.data : event.data.toString();
        const msg = JSON.parse(data);
        if (msg.id === id) {
          clearTimeout(timer);
          ws.close();
          if (msg.error) {
            reject(new Error(`CDP ${method}: ${msg.error.message}`));
          } else {
            resolve(msg.result);
          }
        }
      } catch {
        // Ignore non-matching messages
      }
    };

    ws.onerror = (err: any) => {
      clearTimeout(timer);
      reject(new Error(`CDP WebSocket error: ${err.message || err}`));
    };
  });
}

// ─── Implementation ───────────────────────────────────────────────────────────

export class WindowsCDPBrowserScriptingBackend implements IBrowserScriptingBackend {
  readonly platform: NodeJS.Platform = 'win32';

  async isAvailable(): Promise<boolean> {
    if (process.platform !== 'win32') return false;
    // Prefer Edge — it allows CDP with the default profile.
    // Chrome 120+ blocks --remote-debugging-port with the default data directory.
    for (const browser of ['edge', 'chrome'] as SupportedBrowserType[]) {
      try {
        await this.ensureCDPAvailable(browser);
        return true;
      } catch {
        // Try next browser
      }
    }
    return false;
  }

  getBrowserAppName(browserType: SupportedBrowserType): string {
    return BROWSER_APP_NAMES[browserType] ?? browserType;
  }

  getBrowserAppId(browserType: SupportedBrowserType): string {
    return BROWSER_EXE_NAMES[browserType] ?? `${browserType}.exe`;
  }

  // ── Window & Navigation ─────────────────────────────────────────────────

  async createWindow(browserType: SupportedBrowserType, url: string): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);

    // Open a new tab (CDP doesn't distinguish windows; new tabs are targets)
    // Chrome 120+ requires PUT for /json/new
    const target = await cdpRequest<CDPTarget>(port, `/json/new?${encodeURI(url)}`, 5000, 'PUT');
    return target.id;
  }

  async navigateTo(
    browserType: SupportedBrowserType,
    url: string,
    windowId?: number | string
  ): Promise<void> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const target = await this.resolveTarget(port, windowId);
    if (!target.webSocketDebuggerUrl) {
      throw new Error('CDP: target has no WebSocket URL');
    }
    await cdpWebSocketCommand(target.webSocketDebuggerUrl, 'Page.navigate', { url });
  }

  async getUrl(browserType: SupportedBrowserType, windowId?: number | string): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const target = await this.resolveTarget(port, windowId);
    return target.url;
  }

  async getTitle(browserType: SupportedBrowserType, windowId?: number | string): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const target = await this.resolveTarget(port, windowId);
    return target.title;
  }

  async executeJavaScript(
    browserType: SupportedBrowserType,
    code: string,
    windowId?: number | string
  ): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const target = await this.resolveTarget(port, windowId);
    if (!target.webSocketDebuggerUrl) {
      throw new Error('CDP: target has no WebSocket URL');
    }

    const result = await cdpWebSocketCommand(target.webSocketDebuggerUrl, 'Runtime.evaluate', {
      expression: code,
      returnByValue: true,
      awaitPromise: true,
    });

    if (result?.exceptionDetails) {
      const desc = result.exceptionDetails.exception?.description || 'JS execution error';
      throw new Error(`CDP JavaScript error: ${desc}`);
    }

    const value = result?.result?.value;
    return value !== undefined ? String(value) : '';
  }

  async activate(browserType: SupportedBrowserType): Promise<void> {
    this.assertSupported(browserType);
    const exeName = BROWSER_EXE_NAMES[browserType];
    if (!exeName) return;

    // Use PowerShell to bring the browser window to the foreground
    try {
      await execAsync(
        `powershell -NoProfile -Command "(New-Object -ComObject WScript.Shell).AppActivate('${this.getBrowserAppName(browserType)}')"`,
        { timeout: 5000 }
      );
    } catch {
      // Best-effort activation; ignore failures
    }
  }

  async isLoading(browserType: SupportedBrowserType, windowId?: number | string): Promise<boolean> {
    this.assertSupported(browserType);
    try {
      const port = await this.ensureCDPAvailable(browserType);
      const target = await this.resolveTarget(port, windowId);
      if (!target.webSocketDebuggerUrl) return false;

      const result = await cdpWebSocketCommand(target.webSocketDebuggerUrl, 'Runtime.evaluate', {
        expression: 'document.readyState !== "complete"',
        returnByValue: true,
      });
      return result?.result?.value === true;
    } catch {
      return false;
    }
  }

  async closeWindow(browserType: SupportedBrowserType, windowId: number | string): Promise<void> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const targetId = String(windowId);
    await cdpPut(port, `/json/close/${targetId}`);
  }

  // ── Tab Management ──────────────────────────────────────────────────────

  async listTabsRaw(
    browserType: SupportedBrowserType,
    _windowId?: number | string
  ): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const targets = await cdpRequest<CDPTarget[]>(port, '/json/list');
    const pages = targets.filter(t => t.type === 'page');

    return pages
      .map((t, i) => `windowId:0, tabIndex:${i + 1}, tabUrl:${t.url}, tabTitle:${t.title}`)
      .join(', ');
  }

  async createTabRaw(
    browserType: SupportedBrowserType,
    url?: string,
    _windowId?: number | string
  ): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    // Chrome 120+ requires PUT for /json/new
    const target = await cdpRequest<CDPTarget>(
      port,
      url ? `/json/new?${encodeURI(url)}` : '/json/new',
      5000,
      'PUT'
    );
    return target.id;
  }

  async closeTabRaw(
    browserType: SupportedBrowserType,
    windowId?: number | string
  ): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const target = await this.resolveTarget(port, windowId);
    await cdpPut(port, `/json/close/${target.id}`);
    return 'closed';
  }

  async switchTabRaw(
    browserType: SupportedBrowserType,
    tabIndex: number,
    _windowId?: number | string
  ): Promise<string> {
    this.assertSupported(browserType);
    const port = await this.ensureCDPAvailable(browserType);
    const targets = await cdpRequest<CDPTarget[]>(port, '/json/list');
    const pages = targets.filter(t => t.type === 'page');
    const target = pages[tabIndex - 1]; // 1-indexed
    if (!target) throw new Error(`CDP: no tab at index ${tabIndex} (${pages.length} tabs open)`);
    await cdpPut(port, `/json/activate/${target.id}`);
    return target.id;
  }

  // ─── Internal Helpers ───────────────────────────────────────────────────

  private assertSupported(browserType: SupportedBrowserType): void {
    if (!CDP_PORTS[browserType]) {
      throw new Error(
        `${browserType} is not supported on Windows via CDP. Only Chrome and Edge are supported.`
      );
    }
  }

  private async ensureCDPAvailable(browserType: SupportedBrowserType): Promise<number> {
    const port = CDP_PORTS[browserType]!;

    // Check if CDP is already responding
    try {
      await cdpRequest(port, '/json/version', 2000);
      return port;
    } catch {
      // CDP not available — try to launch the browser with the debug flag
    }

    const exePath = this.findBrowserExecutable(browserType);
    if (!exePath) {
      throw new Error(
        `${this.getBrowserAppName(browserType)} executable not found. ` +
          'Install Chrome or Edge, or set the debug port manually.'
      );
    }

    // Check if the browser is already running (without debug port)
    const exeName = BROWSER_EXE_NAMES[browserType]!;
    const isRunning = this.isProcessRunning(exeName);

    if (isRunning) {
      // Browser is running but without debug port.
      // We can't attach CDP to an already-running browser without the flag.
      // Inform the caller to restart the browser.
      throw new Error(
        `${this.getBrowserAppName(browserType)} is running but without remote debugging enabled. ` +
          `Close all ${this.getBrowserAppName(browserType)} windows and try again, ` +
          `or launch it manually with: "${exePath}" --remote-debugging-port=${port}`
      );
    }

    // Launch the browser with the debug port
    console.log(
      `🌐 [WindowsCDP] Launching ${this.getBrowserAppName(browserType)} with CDP on port ${port}`
    );
    const launchArgs = [`--remote-debugging-port=${port}`];

    // Chrome 120+ requires a non-default user-data-dir for remote debugging.
    // Edge does not have this restriction. For Chrome, use a dedicated CDP directory.
    if (browserType === 'chrome') {
      const localAppData =
        process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local');
      const cdpDataDir = path.join(localAppData, 'Google', 'Chrome', 'CDP Data');
      launchArgs.push(`--user-data-dir=${cdpDataDir}`);
    }

    spawn(exePath, launchArgs, {
      detached: true,
      stdio: 'ignore',
      shell: false,
    }).unref();

    // Wait for the debug port to become available
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      try {
        await cdpRequest(port, '/json/version', 2000);
        return port;
      } catch {
        // Keep waiting
      }
    }

    throw new Error(
      `${this.getBrowserAppName(browserType)} launched but CDP port ${port} did not respond within 10 seconds`
    );
  }

  private findBrowserExecutable(browserType: SupportedBrowserType): string | null {
    const candidates = BROWSER_EXECUTABLES[browserType];
    if (!candidates) return null;

    const fs = require('fs');
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private isProcessRunning(exeName: string): boolean {
    try {
      const result = execSync(`tasklist /FI "IMAGENAME eq ${exeName}" /NH`, {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      });
      return result.toLowerCase().includes(exeName.toLowerCase());
    } catch {
      return false;
    }
  }

  private async resolveTarget(port: number, windowId?: number | string): Promise<CDPTarget> {
    const targets = await cdpRequest<CDPTarget[]>(port, '/json/list');
    const pages = targets.filter(t => t.type === 'page');

    if (!pages.length) {
      throw new Error('CDP: no browser tabs/pages found');
    }

    if (windowId) {
      const targetId = String(windowId);
      const match = pages.find(t => t.id === targetId);
      if (match) return match;
      // Fallback: treat windowId as a numeric index
      const idx = parseInt(targetId, 10);
      if (!isNaN(idx) && idx >= 0 && idx < pages.length) {
        return pages[idx];
      }
      throw new Error(`CDP: target ${targetId} not found among ${pages.length} pages`);
    }

    // Return the first page (most recently active)
    return pages[0];
  }
}
