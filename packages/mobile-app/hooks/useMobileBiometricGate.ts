import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import * as LocalAuthentication from 'expo-local-authentication';

const BIOMETRIC_UNLOCK_GRACE_MS = 15 * 60 * 1000;
const BIOMETRIC_PROMPT_TITLE = 'Unlock Aglit AI';
const BIOMETRIC_INITIAL_DELAY_MS = 800;
const BIOMETRIC_AUTH_TIMEOUT_MS = 15000;

const cancelAuthenticateIfSupported = () => {
  const cancelAuthenticate = (
    LocalAuthentication as { cancelAuthenticate?: (() => void) | undefined }
  ).cancelAuthenticate;
  if (typeof cancelAuthenticate !== 'function') {
    return;
  }
  try {
    cancelAuthenticate();
  } catch {
    // Ignore cancellation errors.
  }
};

export function useMobileBiometricGate({
  hasSession,
  isRestoringSession,
  t,
}: {
  hasSession: boolean;
  isRestoringSession: boolean;
  t: (...args: any[]) => string;
}) {
  const isDevBypass = __DEV__;

  const [isBiometricUnlocked, setIsBiometricUnlocked] = useState(
    Platform.OS !== 'ios' && Platform.OS !== 'android'
  );
  const [isBiometricChecking, setIsBiometricChecking] = useState(false);
  const [biometricError, setBiometricError] = useState<string | null>(null);
  const biometricTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const biometricInitialTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const biometricHardTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const biometricAuthInFlightRef = useRef(false);
  const biometricInitialAttemptedRef = useRef(false);
  const biometricAutoRetryBlockedRef = useRef(false);
  const lastBiometricUnlockRef = useRef<number | null>(null);
  const previousHasSessionRef = useRef(hasSession);

  const clearBiometricTimer = useCallback(() => {
    if (biometricTimerRef.current) {
      clearTimeout(biometricTimerRef.current);
      biometricTimerRef.current = null;
    }
  }, []);

  const authenticateBiometricWithTimeout = useCallback(
    async (options: LocalAuthentication.LocalAuthenticationOptions) => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<LocalAuthentication.LocalAuthenticationResult>(resolve => {
        timeoutId = setTimeout(() => {
          cancelAuthenticateIfSupported();
          resolve({ success: false, error: 'timeout' });
        }, BIOMETRIC_AUTH_TIMEOUT_MS);
      });

      try {
        const result = await Promise.race([
          LocalAuthentication.authenticateAsync(options),
          timeoutPromise,
        ]);
        return result;
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
    },
    []
  );

  const requestBiometricUnlock = useCallback(
    async (isManual = false) => {
      if (isDevBypass || Platform.OS === 'web') {
        setIsBiometricUnlocked(true);
        return true;
      }
      if (!hasSession) {
        setIsBiometricUnlocked(true);
        setBiometricError(null);
        return true;
      }

      if (!isManual && biometricAutoRetryBlockedRef.current) {
        return false;
      }

      if (biometricAuthInFlightRef.current) {
        return false;
      }

      biometricAuthInFlightRef.current = true;
      setIsBiometricChecking(true);
      setBiometricError(null);
      if (biometricHardTimeoutRef.current) {
        clearTimeout(biometricHardTimeoutRef.current);
        biometricHardTimeoutRef.current = null;
      }
      biometricHardTimeoutRef.current = setTimeout(() => {
        if (!biometricAuthInFlightRef.current) {
          return;
        }
        console.warn('[biometric] hard timeout reached, resetting state');
        biometricAuthInFlightRef.current = false;
        setIsBiometricChecking(false);
        setIsBiometricUnlocked(false);
        setBiometricError('Unlock timed out. Tap Unlock to try again.');
        biometricAutoRetryBlockedRef.current = true;
      }, BIOMETRIC_AUTH_TIMEOUT_MS + 5000);
      if (isManual) {
        biometricAutoRetryBlockedRef.current = false;
      }

      try {
        const platformSupportsBiometrics = Platform.OS === 'ios' || Platform.OS === 'android';
        if (!platformSupportsBiometrics) {
          setIsBiometricUnlocked(true);
          return true;
        }
        let enrolledLevel: number | null = null;
        try {
          enrolledLevel = await LocalAuthentication.getEnrolledLevelAsync();
        } catch {
          enrolledLevel = null;
        }
        const hasDeviceCredential =
          enrolledLevel !== null && enrolledLevel >= LocalAuthentication.SecurityLevel.SECRET;
        const hasBiometrics =
          enrolledLevel !== null &&
          enrolledLevel >= LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK;
        console.info('[biometric] enrolledLevel', enrolledLevel, {
          hasDeviceCredential,
          hasBiometrics,
        });

        if (__DEV__) {
          setIsBiometricUnlocked(true);
          setBiometricError(null);
          biometricAutoRetryBlockedRef.current = false;
          lastBiometricUnlockRef.current = Date.now();
          return true;
        }

        if (!hasDeviceCredential && !hasBiometrics) {
          setIsBiometricUnlocked(true);
          setBiometricError(null);
          return true;
        }

        // Avoid freezing the UI on automatic passcode-only prompts, which often time out in dev/simulator.
        if (!isManual && hasDeviceCredential && !hasBiometrics) {
          setIsBiometricUnlocked(true);
          setBiometricError(null);
          biometricAutoRetryBlockedRef.current = false;
          lastBiometricUnlockRef.current = Date.now();
          return true;
        }

        const result = await authenticateBiometricWithTimeout({
          promptMessage: hasBiometrics ? BIOMETRIC_PROMPT_TITLE : 'Enter device PIN',
          fallbackLabel: 'Use Passcode',
          cancelLabel: 'Cancel',
          disableDeviceFallback: false,
          biometricsSecurityLevel: 'weak',
          requireConfirmation: false,
        });
        console.info('[biometric] result', result);

        if (result.success) {
          lastBiometricUnlockRef.current = Date.now();
          setIsBiometricUnlocked(true);
          setBiometricError(null);
          biometricAutoRetryBlockedRef.current = false;
          return true;
        }

        setIsBiometricUnlocked(false);
        if (result.error === 'timeout') {
          setBiometricError('Unlock timed out. Tap Unlock to try again.');
        } else if (result.error === 'not_enrolled') {
          setBiometricError('Set a device PIN to unlock.');
        } else {
          setBiometricError(result.error ?? 'Unlock required');
        }
        if (!isManual) {
          biometricAutoRetryBlockedRef.current = true;
        }
        return false;
      } catch (error) {
        console.warn('[biometric] Unlock failed', error);
        setIsBiometricUnlocked(false);
        setBiometricError('Unlock required');
        if (!isManual) {
          biometricAutoRetryBlockedRef.current = true;
        }
        return false;
      } finally {
        if (biometricHardTimeoutRef.current) {
          clearTimeout(biometricHardTimeoutRef.current);
          biometricHardTimeoutRef.current = null;
        }
        biometricAuthInFlightRef.current = false;
        setIsBiometricChecking(false);
      }
    },
    [authenticateBiometricWithTimeout, hasSession, isDevBypass]
  );

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return;
    }
    const hadSession = previousHasSessionRef.current;
    previousHasSessionRef.current = hasSession;
    if (!hasSession) {
      biometricInitialAttemptedRef.current = false;
      biometricAutoRetryBlockedRef.current = false;
      lastBiometricUnlockRef.current = Date.now();
      setIsBiometricUnlocked(true);
      setBiometricError(null);
      if (biometricInitialTimerRef.current) {
        clearTimeout(biometricInitialTimerRef.current);
        biometricInitialTimerRef.current = null;
      }
      return;
    }
    if (!hadSession && !isRestoringSession) {
      lastBiometricUnlockRef.current = Date.now();
      setIsBiometricUnlocked(true);
      setBiometricError(null);
      biometricAutoRetryBlockedRef.current = false;
      biometricInitialAttemptedRef.current = false;
      return;
    }
    if (biometricInitialAttemptedRef.current) {
      return;
    }
    biometricInitialAttemptedRef.current = true;
    if (biometricInitialTimerRef.current) {
      clearTimeout(biometricInitialTimerRef.current);
    }
    biometricInitialTimerRef.current = setTimeout(() => {
      if (AppState.currentState !== 'active') {
        return;
      }
      void requestBiometricUnlock(false);
    }, BIOMETRIC_INITIAL_DELAY_MS);

    return () => {
      if (biometricInitialTimerRef.current) {
        clearTimeout(biometricInitialTimerRef.current);
        biometricInitialTimerRef.current = null;
      }
    };
  }, [hasSession, isRestoringSession, requestBiometricUnlock]);

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return undefined;
    }
    if (!hasSession) {
      clearBiometricTimer();
      return undefined;
    }
    if (!isBiometricUnlocked) {
      clearBiometricTimer();
      return undefined;
    }

    const unlockedAt = lastBiometricUnlockRef.current ?? Date.now();
    lastBiometricUnlockRef.current = unlockedAt;
    const elapsed = Date.now() - unlockedAt;
    const delay = Math.max(1000, BIOMETRIC_UNLOCK_GRACE_MS - elapsed);

    clearBiometricTimer();
    biometricTimerRef.current = setTimeout(() => {
      setIsBiometricUnlocked(false);
      setBiometricError(t('mobileApp.biometric.unlockRequired'));
    }, delay);

    return clearBiometricTimer;
  }, [clearBiometricTimer, hasSession, isBiometricUnlocked, t]);

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return undefined;
    }
    if (!hasSession) {
      return undefined;
    }
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState !== 'active') {
        if (biometricAuthInFlightRef.current) {
          cancelAuthenticateIfSupported();
          biometricAuthInFlightRef.current = false;
          setIsBiometricChecking(false);
          biometricAutoRetryBlockedRef.current = false;
        }
        return;
      }

      const lastUnlock = lastBiometricUnlockRef.current;
      const expired = !lastUnlock || Date.now() - lastUnlock >= BIOMETRIC_UNLOCK_GRACE_MS;
      if (!isBiometricUnlocked || expired) {
        void requestBiometricUnlock(false);
      }
    });

    return () => subscription.remove();
  }, [hasSession, isBiometricUnlocked, requestBiometricUnlock]);

  return {
    isBiometricUnlocked: isDevBypass ? true : isBiometricUnlocked,
    isBiometricChecking: isDevBypass ? false : isBiometricChecking,
    biometricError: isDevBypass ? null : biometricError,
    requestBiometricUnlock: isDevBypass ? async () => true : requestBiometricUnlock,
  };
}
