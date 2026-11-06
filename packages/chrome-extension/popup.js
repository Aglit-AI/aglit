'use strict';
document.getElementById('scripts').addEventListener('click', () => { void chrome.runtime.openOptionsPage(); });
async function update(action) {
  try {
    const result = await chrome.runtime.sendMessage({ action });
    document.getElementById('status').textContent = result.active
      ? 'FIDO2 forwarding is enabled for the connected viewer.'
      : result.connected ? 'Connected. Enable FIDO2 in your desktop stream.'
        : result.error || 'Waiting for Aglit. Enable FIDO2 in the desktop stream, then retry.';
  } catch { document.getElementById('status').textContent = 'The extension is unavailable. Reload it and retry.'; }
}
document.getElementById('connect').addEventListener('click', () => { void update('connect'); });
void update('status');

// Resolve the window before the click to preserve Chrome's direct user gesture.
let codexWindowId;
const codexButton = document.getElementById('codex');
codexButton.disabled = true;
void chrome.windows.getCurrent().then(current => {
  codexWindowId = current.id;
  codexButton.disabled = false;
}).catch(() => { codexButton.textContent = 'Reopen the extension to use Codex'; });
codexButton.addEventListener('click', () => {
  void chrome.sidePanel.open({ windowId: codexWindowId }).then(() => {
    window.close();
  }).catch(() => {
    document.getElementById('status').textContent = 'Codex could not open. Try reopening the extension.';
  });
});
