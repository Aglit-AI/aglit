import { useEffect, useState } from 'react';

import { localDeviceId } from '../api/local-device-transport';

/**
 * The device id this phone's own employee answers for inside the Console
 * document, or null while that employee is closed. The native app publishes it
 * through `window.aglitLocalDevice` and fires `aglit-local-device-changed`.
 */
export function useLocalDeviceId(): string | null {
  const [deviceId, setDeviceId] = useState(localDeviceId);
  useEffect(() => {
    const update = () => setDeviceId(localDeviceId());
    window.addEventListener('aglit-local-device-changed', update);
    update();
    return () => window.removeEventListener('aglit-local-device-changed', update);
  }, []);
  return deviceId;
}
