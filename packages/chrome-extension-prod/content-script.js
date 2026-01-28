chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'pageInfo') {
    sendResponse({
      ok: true,
      title: document.title,
      url: window.location.href,
    });
    return true;
  }

  if (message?.type === 'ping') {
    sendResponse({ ok: true, ready: true });
    return true;
  }

  return false;
});
