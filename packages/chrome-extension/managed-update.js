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
      status.textContent = 'Browser bridge is current.';
      const tab = await chrome.tabs.getCurrent();
      if (typeof tab?.id === 'number') await chrome.tabs.remove(tab.id);
      return;
    }
    status.textContent = 'Updating the browser bridge…';
    chrome.runtime.reload();
  } catch (error) {
    status.textContent = `Browser bridge update failed: ${error.message}`;
  }
})();
