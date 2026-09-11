import { execFile } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';

const execFileAsync = promisify(execFile);

/** Adopts the prepared managed extension in an owned browser surface without restarting Chrome. */
export async function bootstrapManagedChromeExtensionWorker(
  expected: { extensionId: string; version: string },
  verify: () => Promise<boolean>,
  installed?: { extensionPath: string; profileDirectory: string }
): Promise<boolean> {
  if (!/^[a-p]{32}$/.test(expected.extensionId) || !/^\d+(?:\.\d+){0,3}$/.test(expected.version))
    return false;
  if (process.platform === 'win32') {
    if (!installed) return false;
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(__dirname, 'managed-chrome-extension-bootstrap.ps1'),
        '-ExtensionPath',
        installed.extensionPath,
        '-ProfileDirectory',
        installed.profileDirectory,
        '-ExtensionId',
        expected.extensionId,
      ],
      { timeout: 60000, windowsHide: true }
    );
    return verify();
  }
  if (process.platform !== 'darwin') return false;
  const url = `chrome-extension://${expected.extensionId}/managed-update.html?id=${expected.extensionId}&version=${expected.version}`;
  const { stdout } = await execFileAsync(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `
    function run(args) {
      const chrome = Application('Google Chrome');
      if (!chrome.running() || !chrome.windows().length) throw Error('Existing Chrome window required');
      const window = chrome.windows()[0];
      const active = window.activeTabIndex();
      const tab = chrome.Tab({url: args[0]});
      window.tabs.push(tab);
      const created = window.tabs[window.tabs.length - 1];
      window.activeTabIndex = active;
      return JSON.stringify({windowId: window.id(), tabId: created.id()});
    }
  `,
      url,
    ],
    { timeout: 5000 }
  );
  const owned = JSON.parse(stdout.trim()) as { windowId: number; tabId: number };
  try {
    return await verify();
  } finally {
    await execFileAsync(
      '/usr/bin/osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        `
      function run(args) {
        const chrome = Application('Google Chrome');
        if (!chrome.running()) return;
        const window = chrome.windows().find(w => String(w.id()) === args[0]);
        const tab = window && window.tabs().find(t => String(t.id()) === args[1]);
        if (tab && tab.url() === args[2]) tab.close();
      }
    `,
        String(owned.windowId),
        String(owned.tabId),
        url,
      ],
      { timeout: 5000 }
    );
  }
}
