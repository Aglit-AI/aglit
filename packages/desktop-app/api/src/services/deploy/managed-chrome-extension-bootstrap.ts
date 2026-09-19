import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { homedir } from 'os';
import { promisify } from 'util';
import * as path from 'path';
import { enableManagedExtensionDeveloperMode } from './managed-chrome-extension-developer-mode';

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
  if (process.platform !== 'darwin' || !installed) return false;
  if (
    !/^(Default|Profile \d+)$/.test(installed.profileDirectory) ||
    !existsSync(
      path.join(homedir(), 'Library/Application Support/Google/Chrome', installed.profileDirectory)
    ) ||
    !existsSync(path.join(installed.extensionPath, 'manifest.json'))
  )
    return false;

  // A missing extension cannot load its own update page. Use a dedicated window
  // in the verified profile for Chrome's existing installation UI instead.
  const marker = `about:blank#aglit-managed-extension-${Date.now()}`;
  const url = `chrome-extension://${expected.extensionId}/managed-update.html?id=${expected.extensionId}&version=${expected.version}`;
  const before = await execFileAsync(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `
    const chrome = Application('Google Chrome');
    if (!chrome.running() || !chrome.windows().length) throw Error('Existing Chrome window required');
    JSON.stringify(chrome.windows().map(window => String(window.id())));
  `,
    ],
    { timeout: 5000 }
  );
  await execFileAsync(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--profile-directory=' + installed.profileDirectory, '--new-window', marker],
    { timeout: 8000 }
  );
  const { stdout } = await execFileAsync(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `
    function run(args) {
      const chrome = Application('Google Chrome');
      const previousWindows = new Set(JSON.parse(args[1]));
      const deadline = Date.now() + 5000;
      do {
        const matches = chrome.windows().filter(window => !previousWindows.has(String(window.id())));
        if (matches.length > 1) throw Error('Chrome installation window ownership is ambiguous');
        if (matches.length === 1 && matches[0].tabs().length === 1) {
          const window = matches[0], tab = window.tabs()[0];
          // Chrome can ignore an internal URL forwarded by its process launcher.
          // Navigate only the uniquely identified new window after ownership is known.
          tab.url = args[0];
          return JSON.stringify({windowId: window.id(), tabId: tab.id()});
        }
        delay(0.1);
      } while (Date.now() < deadline);
      throw Error('Owned Chrome installation window did not appear');
    }
  `,
      marker,
      before.stdout.trim(),
    ],
    { timeout: 6500 }
  );
  const owned = JSON.parse(stdout.trim()) as { windowId: number; tabId: number };
  const enableDeveloperModeScript = `(${enableManagedExtensionDeveloperMode.toString()})(document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode'))`;
  try {
    await execFileAsync(
      '/usr/bin/osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        `
      function run(args) {
        const chrome = Application('Google Chrome');
        const window = chrome.windows.byId(Number(args[0]));
        const tab = window.exists() && window.tabs.byId(Number(args[1]));
        if (!tab || !tab.exists() || tab.url() !== args[2]) throw Error('Owned Chrome installation tab changed');
        const extensionId = args[3], version = args[4], extensionPath = args[5];
        const deadline = Date.now() + 35000;
        const evaluate = code => tab.execute({javascript: code});
        function waitFor(read, message) {
          let lastError;
          do {
            try { const value = read(); if (value) return value; } catch (error) { lastError = error; }
            delay(0.2);
          } while (Date.now() < deadline);
          throw Error(message + (lastError ? ': ' + String(lastError) : ' (tab: ' + tab.url() + ')'));
        }
        tab.url = 'chrome://extensions/';
        waitFor(() => evaluate('Boolean(document.querySelector("extensions-manager")?.shadowRoot && chrome.developerPrivate)'), 'Chrome extension controls unavailable');
        function readExtension() {
          evaluate('globalThis.__aglitManagedSetup = undefined; chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}, items => { globalThis.__aglitManagedSetup = {item:items.find(item => item.id === ' + JSON.stringify(extensionId) + ') || null}; });');
          const state = waitFor(() => evaluate('JSON.stringify(globalThis.__aglitManagedSetup)') || false, 'Chrome extension inventory unavailable');
          return JSON.parse(state).item;
        }
        let item = readExtension();
        // An installed current unpacked bundle is also disabled when Developer mode
        // is turned off. Restore the prerequisite before deciding whether to install.
        evaluate(${JSON.stringify(enableDeveloperModeScript)});
        waitFor(() => evaluate('document.querySelector("extensions-manager").shadowRoot.querySelector("extensions-toolbar").shadowRoot.querySelector("#devMode")?.getAttribute("aria-pressed") === "true"'), 'Managed unpacked extension requires Developer mode');
        item = readExtension();
        // A CRX can be present at the expected version yet unusable (for example,
        // Chrome marks a locally served CRX DISABLE_NOT_VERIFIED). In that state
        // version equality is not proof that the managed extension is usable.
        // Load the verified unpacked bundle so Chrome replaces the disabled copy.
        if (!item || item.version !== version || item.state !== 'ENABLED') {
          const title = 'Aglit extension setup ' + args[0];
          evaluate('document.title = ' + JSON.stringify(title));
          waitFor(() => evaluate('Boolean(document.querySelector("extensions-manager").shadowRoot.querySelector("extensions-toolbar").shadowRoot.querySelector("#loadUnpacked"))'), 'Chrome Load unpacked control unavailable');
          window.index = 1;
          chrome.activate();
          evaluate('document.querySelector("extensions-manager").shadowRoot.querySelector("extensions-toolbar").shadowRoot.querySelector("#loadUnpacked").click()');
          const events = Application('System Events');
          const process = events.processes.byName('Google Chrome');
          const nativeWindow = waitFor(() => process.windows().find(w => w.name().includes(title)), 'Owned native Chrome window unavailable');
          waitFor(() => nativeWindow.sheets().length > 0, 'Chrome folder chooser unavailable');
          if (!process.frontmost()) throw Error('Chrome folder chooser lost focus');
          events.keystroke('g', {using:['command down','shift down']});
          delay(0.3);
          events.keystroke(extensionPath);
          events.keyCode(36);
          delay(0.4);
          const select = waitFor(() => nativeWindow.sheets()[0]?.buttons().find(b => ['Select', 'Open', 'Choose'].includes(b.name()) && b.enabled()), 'Chrome folder confirmation control unavailable');
          select.click();
          // Finder's folder picker can acknowledge AXPress without dismissing the
          // sheet on managed macOS guests. Select is the default button, so Enter
          // provides the same user action through the already-focused chooser.
          delay(0.3);
          if (nativeWindow.sheets().length > 0) events.keyCode(36);
          waitFor(() => { item = readExtension(); return item && item.version === version; }, 'Prepared extension did not install');
        }
        if (item.state !== 'ENABLED') {
          evaluate('chrome.management.setEnabled(' + JSON.stringify(extensionId) + ', true)');
        }
        if (!item.userScriptsAccess?.isActive) {
          evaluate('chrome.developerPrivate.updateExtensionConfiguration({extensionId:' + JSON.stringify(extensionId) + ', userScriptsAccess:true})');
        }
        waitFor(() => { item = readExtension(); return item && item.state === 'ENABLED' && item.userScriptsAccess?.isActive; }, 'Managed extension scripting permission unavailable');
        tab.url = args[6];
        return 'Prepared extension installed and enabled; live native verification follows.';
      }
    `,
        String(owned.windowId),
        String(owned.tabId),
        marker,
        expected.extensionId,
        expected.version,
        installed.extensionPath,
        url,
      ],
      { timeout: 45000 }
    );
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
        const window = chrome.windows.byId(Number(args[0]));
        const tab = window.exists() && window.tabs.byId(Number(args[1]));
        if (tab && tab.exists() && [args[2], args[3], 'chrome://extensions/'].includes(tab.url())) tab.close();
      }
    `,
        String(owned.windowId),
        String(owned.tabId),
        url,
        marker,
      ],
      { timeout: 5000 }
    );
  }
}
