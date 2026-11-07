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


void chrome.runtime.sendMessage({type:'GET_NATIVE_HOST_STATUS'}).then(result=>{
  document.getElementById('browser-status').textContent=result.ok
    ? 'Connected to Aglit. Browser actions are approved in your chat.'
    : 'Open Aglit to connect browser automation.';
}).catch(()=>{document.getElementById('browser-status').textContent='Browser connection is unavailable.';});
