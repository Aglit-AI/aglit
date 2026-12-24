// Private extension page, deliberately absent from web_accessible_resources.
// Runs from the prepared unpacked files even when the old worker cannot reload itself.
(async () => {
  const status = document.getElementById('status');
  try {
    const expected = new URLSearchParams(location.search);
    const manifest = await fetch('manifest.json', { cache: 'no-store' }).then(response => {
      if (!response.ok) throw new Error('Prepared manifest is unavailable');
      return response.json();
    });
    if (expected.get('id') !== chrome.runtime.id || expected.get('version') !== manifest.version) {
      throw new Error('Prepared extension identity or version does not match');
    }
    const installation = await chrome.management.getSelf();
    if (installation.installType !== 'development') {
      throw new Error('This update requires the installed managed unpacked extension');
    }
    if (chrome.runtime.getManifest().version === manifest.version) {
      if (!await chrome.extension.isAllowedFileSchemeAccess()) {
        status.textContent = 'Enable Allow access to file URLs for Aglit in Chrome extension details, then reload this page.';
        const link = document.createElement('a');
        link.textContent = 'Open Aglit extension details';
        link.href = `chrome://extensions/?id=${chrome.runtime.id}`;
        link.addEventListener('click', event => {
          event.preventDefault();
          void chrome.tabs.create({ url: link.href });
        });
        status.append(document.createElement('br'), link);
        return;
      }
      status.textContent = 'Browser bridge is current.';
      const tab = await chrome.tabs.getCurrent();
      if (typeof tab?.id === 'number') await chrome.tabs.remove(tab.id);
      return;
    }
    status.textContent = 'Updating the browser bridge…';
    // Reloading clears session storage but keeps tabs open. Leave the agent tab
    // ownership for the next worker (see AGENT_TAB_HANDOVER_KEY), or those tabs
    // would never be closed. The old worker may predate this, so save it here.
    const key = 'AGLIT_AGENT_TAB_CLEANUP';
    const cleanup = (await chrome.storage.session.get(key))[key];
    if (cleanup) await chrome.storage.local.set({ [`${key}_HANDOVER`]: { savedAt: Date.now(), cleanup } });
    chrome.runtime.reload();
  } catch (error) {
    status.textContent = `Browser bridge update failed: ${error.message}`;
  }
})();
