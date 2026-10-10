export const requestMobileMicrophonePermission = async (): Promise<boolean> => {
  if (typeof window === 'undefined') return true;
  const bridge = (window as any).ReactNativeWebView;
  if (!bridge || typeof bridge.postMessage !== 'function') {
    return true;
  }

  return await new Promise(resolve => {
    let settled = false;
    const handler = (event: Event) => {
      if (settled) return;
      settled = true;
      const detail = (event as CustomEvent)?.detail as { granted?: boolean } | undefined;
      resolve(detail?.granted !== false);
    };
    window.addEventListener('aglit-native-microphone-permission', handler as EventListener, {
      once: true,
    });
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(true);
    }, 1500);
    try {
      bridge.postMessage(JSON.stringify({ type: 'requestMicrophonePermission' }));
    } catch {
      window.clearTimeout(timeoutId);
      if (!settled) {
        settled = true;
        resolve(true);
      }
    }
  });
};
