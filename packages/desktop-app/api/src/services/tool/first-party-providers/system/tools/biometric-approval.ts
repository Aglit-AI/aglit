import { getFetch } from '../../../../../utils/fetch';
import { readLocalSdkAuthorizationToken } from '../../../../sdk/local-sdk-authorization';

/**
 * Set only by the tool dispatcher, on a request from the app window's own renderer
 * whose UI already checked the person at the keyboard. Tool arguments cannot set it.
 */
export const userPresenceVerifiedApproval = Symbol('userPresenceVerifiedApproval');

type BiometricApprovalResult = {
  success: boolean;
  error?: string;
};

type BiometricApprovalOptions = {
  cacheKey: string;
  reason: string;
  systemSettingsService?: {
    isBiometricToolApprovalEnabled(): Promise<boolean>;
  };
  cacheTtlMs?: number;
  promptTimeoutMs?: number;
};

const DEFAULT_PROMPT_TIMEOUT_MS = 20_000;
const touchIdAuthCache = new Map<string, number>();

const withTimeout = async (
  attempt: () => Promise<boolean>,
  timeoutMs: number
): Promise<boolean> => {
  return await Promise.race([
    attempt(),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs)),
  ]);
};

const attemptElectronPrompt = async (reason: string): Promise<boolean> => {
  try {
    const { systemPreferences } = await import('electron');
    if (!systemPreferences?.canPromptTouchID?.()) {
      return false;
    }
    await systemPreferences.promptTouchID(reason || 'Approve tool execution');
    return true;
  } catch {
    return false;
  }
};

const attemptBridgePrompt = async (reason: string): Promise<boolean> => {
  const port = process.env.ELECTRON_BRIDGE_PORT || '49121';
  const fetch = await getFetch();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/bridge/touch-id`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-aglit-bridge-token': readLocalSdkAuthorizationToken() ?? '',
      },
      body: JSON.stringify({ reason }),
    });
    if (!response.ok) {
      return false;
    }
    const payload = (await response.json()) as { success?: boolean } | undefined;
    return payload?.success === true;
  } catch {
    return false;
  }
};

export async function requireBiometricToolApproval(
  options: BiometricApprovalOptions
): Promise<BiometricApprovalResult> {
  if (options.systemSettingsService) {
    const enabled = await options.systemSettingsService.isBiometricToolApprovalEnabled();
    if (!enabled) {
      return { success: true };
    }
  }

  if (process.env.NODE_ENV === 'test' || process.env.AGLIT_SKIP_TOUCH_ID === 'true') {
    return { success: true };
  }

  if (process.platform !== 'darwin') {
    return { success: true };
  }

  const cacheTtlMs = Math.max(0, options.cacheTtlMs ?? 0);
  if (cacheTtlMs > 0) {
    const lastAuthAt = touchIdAuthCache.get(options.cacheKey) ?? 0;
    if (Date.now() - lastAuthAt < cacheTtlMs) {
      return { success: true };
    }
  }

  const promptTimeoutMs = Math.max(1000, options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS);
  const success =
    (await withTimeout(() => attemptElectronPrompt(options.reason), promptTimeoutMs)) ||
    (await withTimeout(() => attemptBridgePrompt(options.reason), promptTimeoutMs));

  if (!success) {
    return { success: false, error: 'Touch ID is required to approve tools.' };
  }

  touchIdAuthCache.set(options.cacheKey, Date.now());
  return { success: true };
}
