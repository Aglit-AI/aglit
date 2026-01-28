const statusIndicator = document.getElementById('statusIndicator');
const statusText = document.getElementById('statusText');
const statusDescription = document.getElementById('statusDescription');

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

function updateStatus(state, text, description) {
  // Remove all status classes
  statusIndicator.classList.remove('connected', 'disconnected', 'error');

  // Add the appropriate class
  if (state) {
    statusIndicator.classList.add(state);
  }

  statusText.textContent = text;
  statusDescription.textContent = description;
}

async function checkConnection() {
  try {
    const response = await sendMessage({ type: 'status' });

    if (!response || !response.ok) {
      updateStatus(
        'error',
        'Connection Error',
        response?.error || 'Failed to connect to background service'
      );
      return;
    }

    // Check if native messaging is connected by trying to get page info
    // This will fail if native host isn't connected
    const nativeTest = await sendMessage({ type: 'getPageInfo' });

    if (nativeTest && nativeTest.ok) {
      updateStatus('connected', 'Connected', 'Desktop app can control this browser');
    } else {
      updateStatus(
        'disconnected',
        'Disconnected',
        'Extension loaded but desktop app not connected'
      );
    }
  } catch (error) {
    updateStatus(
      'error',
      'Connection Failed',
      error.message || 'Unable to communicate with extension'
    );
  }
}

// Check connection on popup open
checkConnection();

// Refresh status every 5 seconds
setInterval(checkConnection, 5000);
