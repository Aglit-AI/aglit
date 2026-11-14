import { app, BrowserWindow, nativeImage, shell } from 'electron';
import type { NativeImage } from 'electron';
import path from 'node:path';

export type ComputerUsePermission = 'screen-recording' | 'accessibility';

/** A local, sandboxed guide; actions are limited to the current pane and its permission helper. */
export function createComputerUsePermissionGuide(openSettings: (permission: ComputerUsePermission) => Promise<unknown>,
  icon: NativeImage = nativeImage.createFromPath(path.join(process.resourcesPath, 'icon.icns')),
  permissionAppName: string | ((permission: ComputerUsePermission) => string) = 'Aglit Screen Control', permissionAppPath?: string) {
  const window = new BrowserWindow({
    width: 540, height: 660, resizable: false, show: false,
    icon, title: 'Set up Aglit Computer Use', backgroundColor: '#ffffff', autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  let dragIcon = icon;
  const fallbackIcon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  );
  let current: ComputerUsePermission = 'screen-recording';
  let cancelled = false;
  let finished = false;
  window.on('closed', () => { if (!finished) cancelled = true; });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (url === 'aglit-permission:settings' && !finished) {
      void openSettings(current).catch(() => { /* Instructions remain available. */ });
    }
    if (url === 'aglit-permission:reveal' && !finished && permissionAppPath) {
      shell.showItemInFolder(permissionAppPath);
    }
    if (url === 'aglit-permission:drag' && !finished && permissionAppPath) {
      window.webContents.startDrag({ file: permissionAppPath, icon: dragIcon.isEmpty() ? fallbackIcon : dragIcon });
    }
    if (url === 'aglit-permission:close') window.close();
  });
  async function render(permission: ComputerUsePermission, complete = false, paused = false) {
    if (window.isDestroyed()) return;
    current = permission;
    const screen = permission === 'screen-recording';
    const permissionLabel = (typeof permissionAppName === 'function' ? permissionAppName(permission) : permissionAppName)
      .replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!);
    const title = complete ? 'Permissions approved' : screen ? 'Share your screen' : 'Allow clicks and typing';
    const pane = screen ? 'Screen &amp; System Audio Recording' : 'Accessibility';
    const detail = complete ? 'You can return to the terminal to finish setup.' : screen
      ? `Allow ${permissionLabel} to show your screen when you connect remotely.`
      : `Allow ${permissionLabel} to control the keyboard and mouse when you connect remotely.`;
    const iconUrl = icon.isEmpty() ? '' : icon.resize({ width: 128, height: 128 }).toDataURL();
    const brand = iconUrl ? `<img src="${iconUrl}" alt="" width="64" height="64">` : '';
    const canDrag = Boolean(permissionAppPath);
    if (permissionAppPath && !complete) {
      const fileIcon = await app.getFileIcon(permissionAppPath, { size: 'normal' }).catch(() => null);
      if (fileIcon && !fileIcon.isEmpty()) dragIcon = fileIcon.resize({ width: 48, height: 48 });
      if (window.isDestroyed()) return;
    }
    const rowIcon = dragIcon.isEmpty() ? '<span aria-hidden="true">APP</span>' : `<img src="${dragIcon.toDataURL()}" alt="" width="48" height="48">`;
    const appIdentity = `${rowIcon}<strong>${permissionLabel}</strong>`;
    const helper = canDrag
      ? `<a class="app-identity draggable" href="aglit-permission:reveal" draggable="true" aria-label="Drag ${permissionLabel} into System Settings">${appIdentity}</a>`
      : `<div class="app-identity">${appIdentity}</div>`;
    const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>Set up Aglit Computer Use</title><style>
*{box-sizing:border-box}body{margin:0;background:#fff;color:#20232a;font:15px -apple-system,BlinkMacSystemFont,sans-serif;padding:32px 36px}.brand{display:flex;align-items:center;gap:12px;margin:0 0 24px;font-size:16px;font-weight:600}.brand img,.app-identity img{object-fit:contain;flex-shrink:0}.app-identity{display:flex;align-items:center;gap:10px}.drag-help{display:flex;flex-direction:column;align-items:flex-end;text-align:right}.draggable{cursor:grab;border:1px dashed #94a8c4;border-radius:8px;padding:6px 10px;margin-bottom:7px;color:inherit;text-decoration:none}.draggable:active{cursor:grabbing}.target .app-identity strong{font-size:15px}h1{font-size:29px;letter-spacing:-.8px;line-height:1.15;margin:29px 0 12px}p{line-height:1.5;color:#606672;margin:0}.steps{display:flex;gap:20px;font-size:12px;color:#737985}.step{display:flex;align-items:center;gap:7px}.number{display:grid;place-items:center;width:21px;height:21px;border:1px solid #d8dce3;border-radius:50%;font-size:11px}.active{color:#244d92}.active .number{background:#244d92;border-color:#244d92;color:white}.instructions{background:#f5f6f8;border-radius:10px;padding:20px;margin:24px 0 18px}.path{font-size:12px;color:#606672;line-height:1.8}.pane{font-size:14px;font-weight:600;color:#20232a}.target{display:flex;gap:12px;align-items:center;border-top:1px solid #e0e3e9;padding-top:17px;margin-top:15px;line-height:1.5}.arrow{color:#244d92;flex-shrink:0}.target strong{display:block;font-size:16px}.target span{font-size:13px;color:#606672}.button{display:block;text-align:center;background:#244d92;color:white;padding:13px;border-radius:9px;text-decoration:none;font-weight:600}.button:focus-visible{outline:3px solid #94b9ef;outline-offset:3px}.status{font-size:12px;text-align:center;margin:13px 0;color:#606672}.status:before{content:'';display:inline-block;width:6px;height:6px;margin-right:7px;border-radius:50%;background:${complete ? '#23834b' : '#c58b21'}}.foot{font-size:12px;margin-top:22px;color:#737985;line-height:1.5}
</style><body><div class="brand">${brand}<span>Aglit Computer Use</span></div><div class="steps" aria-label="Setup progress"><span class="step ${screen || complete ? 'active' : ''}"><span class="number">${!screen || complete ? '✓' : '1'}</span>Screen sharing</span><span class="step ${!screen || complete ? 'active' : ''}"><span class="number">${complete ? '✓' : '2'}</span>Keyboard &amp; mouse</span></div>
<h1>${title}</h1><p>${detail}</p>
${complete ? '<div class="instructions">Screen Recording and Accessibility are approved.</div>' : `<div class="instructions"><div class="path">System Settings › Privacy &amp; Security<br><span class="pane">${pane}</span></div><div class="target"><svg class="arrow" width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true"><path d="M24 14H5m8-8-8 8 8 8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="drag-help">${helper}<span>${canDrag ? 'Drag this app left into the System Settings list to add it. Follow the macOS prompt to allow access.' : 'Add or select this app in the System Settings list and follow the macOS prompt.'}${permissionAppPath ? ' <a href="aglit-permission:reveal">Show in Finder</a>' : ''}</span></div></div></div>`}
<a class="button" href="aglit-permission:${complete ? 'close' : 'settings'}">${complete ? 'Done' : 'Open System Settings'}</a>
<div class="status" role="status">${complete ? 'Both permissions approved' : paused ? 'Not approved yet. Allow access in System Settings, then rerun aglit init.' : 'Waiting for approval · updates automatically'}</div>
<p class="foot">${complete ? '' : `If macOS asks you to quit and reopen ${permissionLabel}, follow that prompt. This guide advances when the permission is detected. You can leave it open beside System Settings.`}</p></body></html>`;
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    if (window.isDestroyed()) return;
    if (!complete && canDrag) {
      await window.webContents.executeJavaScript(`
        document.querySelector('.draggable').addEventListener('dragstart', event => {
          event.preventDefault();
          window.location.href = 'aglit-permission:drag';
        });
      `);
    }
    if (!window.isDestroyed()) window.show();
  }
  return {
    get cancelled() { return cancelled; },
    show: (permission: ComputerUsePermission) => render(permission),
    pause: () => render(current, false, true),
    async finish() { finished = true; await render(current, true); },
    close() { cancelled = true; finished = true; if (!window.isDestroyed()) window.close(); },
  };
}
