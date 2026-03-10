const extensionApi = globalThis.browser ?? globalThis.chrome;
const button = document.getElementById('openController');
const statusNode = document.getElementById('status');

function setStatus(payload) {
  if (!statusNode) {
    return;
  }
  statusNode.textContent = JSON.stringify(payload, null, 2);
}

button?.addEventListener('click', async () => {
  try {
    const url = extensionApi.runtime.getURL('bridge-controller.html');
    const tab = await extensionApi.tabs.create({ url, active: false });
    setStatus({
      ok: true,
      opened: true,
      tabId: tab?.id ?? null,
      url,
    });
  } catch (error) {
    setStatus({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
