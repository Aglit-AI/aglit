type TouchIdResult = {
  success: boolean;
  supported: boolean;
  error?: string;
};

const TOUCH_ID_CHANNEL = 'app:require-touch-id';

const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const platform = navigator.platform?.toLowerCase() ?? '';
  const userAgent = navigator.userAgent?.toLowerCase() ?? '';
  return platform.includes('mac') || userAgent.includes('mac');
};

export const shouldRequireTouchId = (): boolean => isMacPlatform();

export async function requireTouchId(reason: string): Promise<TouchIdResult> {
  if (!isMacPlatform()) {
    return { success: true, supported: false };
  }

  const api = (window as any)?.electronAPI;
  if (!api?.invoke) {
    return { success: true, supported: false };
  }

  try {
    const result = (await api.invoke(TOUCH_ID_CHANNEL, {
      reason,
    })) as TouchIdResult | undefined;
    if (result?.success) {
      return { success: true, supported: true };
    }
    return {
      success: false,
      supported: result?.supported ?? true,
      error: result?.error,
    };
  } catch (error) {
    return {
      success: false,
      supported: true,
      error: error instanceof Error ? error.message : 'Touch ID failed',
    };
  }
}
