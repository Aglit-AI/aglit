/* eslint-disable max-lines */
import { typedApi } from '@/api/desktop-api';
import { useStandaloneTerminalStream } from '@/components/terminal/useStandaloneTerminalStream';
import { copyToClipboard } from '@/utils/urlUtils';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useProviderSettingsStore as providerSettingsStore } from '../../../stores/providerSettingsStore';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
  providerSupportsVision,
} from '../../../utils/providerSettings';
import { fetchProviderSetupStatus } from '../../../utils/setupChecks';
import { SetupWizardDialog } from './SetupWizardDialog';
import { AnywhereAccessMobileStep } from './steps/AnywhereAccessMobileStep';
import { ChromeExtensionStep } from './steps/ChromeExtensionStep';
import { ChromeJsFallbackStep } from './steps/ChromeJsFallbackStep';
import { EnterpriseExtensionMaintenanceStep } from './steps/EnterpriseExtensionMaintenanceStep';
import { GeminiQuickStartStep } from './steps/GeminiQuickStartStep';
import { SmartSummonsStep } from './steps/SmartSummonsStep';
import type { UnifiedSetupStepDefinition, UnifiedSetupStepKey } from './types';

type UnifiedSetupWizardProps = {
  initialSetupChecked: boolean;
  dependencyInstallChecked: boolean;
  skipSetupFlag: boolean;
  isWindows: boolean;
};

type ChromeJsAccessStatus = {
  chromeInstalled: boolean;
  jsAccessEnabled: boolean;
};

type OpenSetupWizardOptions = {
  step?: UnifiedSetupStepKey;
};

const CHROME_EXTENSION_STORE_URL =
  'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const CHROME_EXTENSION_STORE_ID = 'bbobmchijgohbkajmidhccpdgmdfinno';
const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';

export function UnifiedSetupWizard({
  initialSetupChecked,
  dependencyInstallChecked,
  skipSetupFlag,
  isWindows,
}: UnifiedSetupWizardProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [currentStepKey, setCurrentStepKey] = useState<UnifiedSetupStepKey>('gemini');

  const [geminiReady, setGeminiReady] = useState(false);
  const [geminiLaunching, setGeminiLaunching] = useState(false);
  const [geminiErrorMessage, setGeminiErrorMessage] = useState<string | null>(null);
  const [geminiTerminalWindowId, setGeminiTerminalWindowId] = useState<string | null>(null);

  const [chromeExtensionStatus, setChromeExtensionStatus] = useState<any | null>(null);

  const [showChromeJsFallbackStep, setShowChromeJsFallbackStep] = useState(false);
  const [chromeJsStatus, setChromeJsStatus] = useState<ChromeJsAccessStatus>({
    chromeInstalled: false,
    jsAccessEnabled: true,
  });
  const [chromeJsPolling, setChromeJsPolling] = useState(false);

  const [smartSummonsSkipped, setSmartSummonsSkipped] = useState(false);
  const [anywhereAccessMobileSkipped, setAnywhereAccessMobileSkipped] = useState(false);
  const [enterpriseMaintenanceSkipped, setEnterpriseMaintenanceSkipped] = useState(false);

  const [nextPending, setNextPending] = useState(false);
  const [nextValidationMessage, setNextValidationMessage] = useState<string | null>(null);

  const [chromeExtensionDownloadBusy, setChromeExtensionDownloadBusy] = useState(false);

  const chromeJsPollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chromeExtensionStatusInFlightRef = useRef(false);
  const chromeExtensionStatusRef = useRef<any | null>(null);
  const chromeExtensionStatusPromiseRef = useRef<Promise<any | null> | null>(null);
  const autoOpenCheckedRef = useRef(false);
  const deferredOpenOptionsRef = useRef<OpenSetupWizardOptions | undefined>(undefined);
  const geminiAutoLaunchAttemptedRef = useRef(false);

  const wakeWordSummonEnabled = providerSettingsStore(state => state.wakeWordSummonEnabled);
  const setWakeWordSummonEnabled = providerSettingsStore(state => state.setWakeWordSummonEnabled);
  const showEnterpriseExtensionSetup = providerSettingsStore(
    state => state.showEnterpriseExtensionSetup
  );

  const geminiTerminalState = useStandaloneTerminalStream({
    windowId: geminiTerminalWindowId,
    enabled: isOpen && currentStepKey === 'gemini' && Boolean(geminiTerminalWindowId),
  });

  const primeGeminiProviderDefaults = useCallback(async () => {
    await typedApi.put('/system/user-settings', {
      providerSettings: {
        chatProvider: 'gemini',
        chatModel: getDefaultModelForProvider('gemini') ?? '',
        visionProvider: 'gemini',
        visionModel: getDefaultVisionModelForProvider('gemini') ?? '',
      },
    });
  }, []);

  const checkGeminiReady = useCallback(async () => {
    try {
      const credentialsResponse = await typedApi.get('/system/setup/providers/gemini/credentials');
      const hasGeminiCredentials = Boolean(credentialsResponse?.data?.exists);

      const providerStatus = await fetchProviderSetupStatus();
      const chatProvider = providerStatus.providerSettings?.chatProvider ?? null;
      const normalizedChatProvider =
        typeof chatProvider === 'string' ? chatProvider.trim().toLowerCase() : null;
      const isGeminiTarget = !normalizedChatProvider || normalizedChatProvider === 'gemini';
      const providerReady =
        providerStatus.providerAuthenticated &&
        (!providerSupportsVision(chatProvider) || providerStatus.visionProviderAuthenticated);

      const ready = !isGeminiTarget || (hasGeminiCredentials && providerReady);
      setGeminiReady(ready);
      return ready;
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to check Gemini status:', error);
      return false;
    }
  }, []);

  const shouldShowChromeExtensionSetup = useCallback((status?: any) => {
    if (!status?.chromeInstalled) {
      return false;
    }
    if (!status?.extensionInstalled) {
      return true;
    }
    if (!status?.connected) {
      return true;
    }
    if (status?.userScriptsEnabled === false || status?.userScriptsLastError) {
      return true;
    }
    if (status?.userScriptsSupported && status?.userScriptsEnabled === false) {
      return true;
    }
    return false;
  }, []);

  const refreshChromeExtensionStatus = useCallback(async () => {
    if (chromeExtensionStatusPromiseRef.current) {
      return chromeExtensionStatusPromiseRef.current;
    }

    const request = (async () => {
      chromeExtensionStatusInFlightRef.current = true;
      try {
        await typedApi.post('/system/chrome-extension-ensure', undefined as never);
        const response = (await typedApi.get('/system/chrome-extension-status')) as any;

        if (
          response?.extensionInstalled &&
          response?.connected === false &&
          response?.nativeHostManifestExists === false
        ) {
          try {
            await (typedApi as any).post('/system/chrome-extension-install-native-host', undefined);
          } catch (error) {
            console.warn('⚠️ [UnifiedSetupWizard] Failed to install native host:', error);
          }
        }

        chromeExtensionStatusRef.current = response;
        setChromeExtensionStatus(response);
        return response;
      } catch (error) {
        console.warn('⚠️ [UnifiedSetupWizard] Chrome extension status check failed:', error);
        return chromeExtensionStatusRef.current;
      } finally {
        chromeExtensionStatusInFlightRef.current = false;
        chromeExtensionStatusPromiseRef.current = null;
      }
    })();

    chromeExtensionStatusPromiseRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    chromeExtensionStatusRef.current = chromeExtensionStatus;
  }, [chromeExtensionStatus]);

  const checkChromeJsStatus = useCallback(async () => {
    try {
      const response = await typedApi.get('/system/chrome-js-access-status');
      const next = {
        chromeInstalled: Boolean(response?.chromeInstalled),
        jsAccessEnabled: Boolean(response?.jsAccessEnabled),
      };
      setChromeJsStatus(next);
      return next;
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Chrome JS access check failed:', error);
      return chromeJsStatus;
    }
  }, [chromeJsStatus]);

  const refreshSetupStatuses = useCallback(async () => {
    const [nextGeminiReady, nextChromeStatus] = await Promise.all([
      checkGeminiReady(),
      refreshChromeExtensionStatus(),
    ]);
    const nextChromeJs = showChromeJsFallbackStep ? await checkChromeJsStatus() : chromeJsStatus;

    return {
      geminiReady: nextGeminiReady,
      chromeNeedsSetup:
        !showChromeJsFallbackStep && shouldShowChromeExtensionSetup(nextChromeStatus),
      chromeJsReady: !showChromeJsFallbackStep || Boolean(nextChromeJs?.jsAccessEnabled),
    };
  }, [
    checkChromeJsStatus,
    checkGeminiReady,
    chromeJsStatus,
    refreshChromeExtensionStatus,
    shouldShowChromeExtensionSetup,
    showChromeJsFallbackStep,
  ]);

  const chromeExtensionStatusNote = useMemo(() => {
    if (!chromeExtensionStatus?.extensionInstalled) {
      return null;
    }
    const lastError =
      typeof chromeExtensionStatus?.userScriptsLastError === 'string'
        ? chromeExtensionStatus.userScriptsLastError.trim()
        : '';
    if (chromeExtensionStatus.userScriptsSupported === false) {
      return lastError
        ? `Detected: user scripts are disabled in Chrome. ${lastError}`
        : 'Detected: user scripts are disabled in Chrome.';
    }
    if (chromeExtensionStatus.userScriptsSupported === true) {
      if (chromeExtensionStatus.userScriptsEnabled === false) {
        return 'Detected: user scripts are supported, but not enabled yet.';
      }
      if (chromeExtensionStatus.userScriptsEnabled === true) {
        return 'Detected: user scripts are enabled.';
      }
    }
    return null;
  }, [
    chromeExtensionStatus?.extensionInstalled,
    chromeExtensionStatus?.userScriptsEnabled,
    chromeExtensionStatus?.userScriptsLastError,
    chromeExtensionStatus?.userScriptsSupported,
  ]);

  const steps = useMemo<UnifiedSetupStepDefinition[]>(() => {
    const result: UnifiedSetupStepDefinition[] = [
      {
        key: 'gemini',
        label: 'Quick start with Gemini',
        description: 'Authenticate Gemini and confirm credentials.',
      },
      {
        key: 'chrome-extension',
        label: 'Chrome extension',
        description: 'Install and enable user scripts.',
      },
    ];

    if (!isWindows && showChromeJsFallbackStep) {
      result.push({
        key: 'chrome-js-fallback',
        label: 'AppleScript fallback',
        description: 'Enable JavaScript from Apple Events in Chrome.',
      });
    }

    result.push({
      key: 'smart-summons',
      label: 'Smart Summons',
      description: 'Enable wake-word summon or skip for now.',
      optional: true,
    });

    result.push({
      key: 'anywhere-access-mobile',
      label: 'Anywhere Access mobile app',
      description: 'Download the iOS or Android app, or skip for now.',
      optional: true,
    });

    if (showEnterpriseExtensionSetup) {
      result.push({
        key: 'enterprise-extension',
        label: 'Enterprise maintenance',
        description: 'Managed/unpacked extension tools.',
        optional: true,
      });
    }

    return result;
  }, [isWindows, showChromeJsFallbackStep, showEnterpriseExtensionSetup]);

  const isChromeExtensionReady = useMemo(
    () => showChromeJsFallbackStep || !shouldShowChromeExtensionSetup(chromeExtensionStatus),
    [chromeExtensionStatus, shouldShowChromeExtensionSetup, showChromeJsFallbackStep]
  );

  const isChromeJsReady = useMemo(
    () => !showChromeJsFallbackStep || chromeJsStatus.jsAccessEnabled,
    [chromeJsStatus.jsAccessEnabled, showChromeJsFallbackStep]
  );

  const isSmartSummonsReady = wakeWordSummonEnabled || smartSummonsSkipped;
  const isAnywhereAccessMobileReady = anywhereAccessMobileSkipped;
  const isEnterpriseStepReady = !showEnterpriseExtensionSetup || enterpriseMaintenanceSkipped;

  const completedSteps = useMemo(() => {
    const completed = new Set<UnifiedSetupStepKey>();

    if (geminiReady) {
      completed.add('gemini');
    }
    if (isChromeExtensionReady) {
      completed.add('chrome-extension');
    }
    if (isChromeJsReady) {
      completed.add('chrome-js-fallback');
    }
    if (isSmartSummonsReady) {
      completed.add('smart-summons');
    }
    if (isAnywhereAccessMobileReady) {
      completed.add('anywhere-access-mobile');
    }
    if (isEnterpriseStepReady) {
      completed.add('enterprise-extension');
    }

    return completed;
  }, [
    geminiReady,
    isAnywhereAccessMobileReady,
    isChromeExtensionReady,
    isChromeJsReady,
    isEnterpriseStepReady,
    isSmartSummonsReady,
  ]);

  const stepIndex = useMemo(
    () =>
      Math.max(
        0,
        steps.findIndex(step => step.key === currentStepKey)
      ),
    [currentStepKey, steps]
  );

  const determineInitialStep = useCallback(
    (status?: {
      geminiReady: boolean;
      chromeNeedsSetup: boolean;
      chromeJsReady: boolean;
    }): UnifiedSetupStepKey | null => {
      const source = status ?? {
        geminiReady,
        chromeNeedsSetup: !isChromeExtensionReady,
        chromeJsReady: isChromeJsReady,
      };

      if (!source.geminiReady) {
        return 'gemini';
      }
      if (source.chromeNeedsSetup) {
        return 'chrome-extension';
      }
      if (!source.chromeJsReady && !isWindows && showChromeJsFallbackStep) {
        return 'chrome-js-fallback';
      }
      return null;
    },
    [geminiReady, isChromeExtensionReady, isChromeJsReady, isWindows, showChromeJsFallbackStep]
  );

  const openWizard = useCallback(
    async (options?: OpenSetupWizardOptions) => {
      const status = await refreshSetupStatuses();
      const target = options?.step ?? determineInitialStep(status) ?? 'gemini';
      setCurrentStepKey(target);
      setIsOpen(true);
    },
    [determineInitialStep, refreshSetupStatuses]
  );

  const handleOpenSetupWizardGlobal = useCallback(
    (options?: OpenSetupWizardOptions) => {
      if (!dependencyInstallChecked) {
        deferredOpenOptionsRef.current = options;
        return;
      }
      void openWizard(options);
    },
    [dependencyInstallChecked, openWizard]
  );

  useEffect(() => {
    (window as any).openSetupWizard = handleOpenSetupWizardGlobal;

    return () => {
      if ((window as any).openSetupWizard === handleOpenSetupWizardGlobal) {
        delete (window as any).openSetupWizard;
      }
    };
  }, [handleOpenSetupWizardGlobal]);

  useEffect(() => {
    if (skipSetupFlag) {
      setIsOpen(false);
    }
  }, [skipSetupFlag]);

  useEffect(() => {
    if (!dependencyInstallChecked || !deferredOpenOptionsRef.current) {
      return;
    }

    const pendingOptions = deferredOpenOptionsRef.current;
    deferredOpenOptionsRef.current = undefined;
    void openWizard(pendingOptions);
  }, [dependencyInstallChecked, openWizard]);

  useEffect(() => {
    if (
      skipSetupFlag ||
      !initialSetupChecked ||
      !dependencyInstallChecked ||
      autoOpenCheckedRef.current
    ) {
      return;
    }

    autoOpenCheckedRef.current = true;
    const timer = setTimeout(() => {
      void (async () => {
        const status = await refreshSetupStatuses();
        const target = determineInitialStep(status);
        if (target) {
          setCurrentStepKey(target);
          setIsOpen(true);
        }
      })();
    }, 1200);

    return () => clearTimeout(timer);
  }, [
    dependencyInstallChecked,
    determineInitialStep,
    initialSetupChecked,
    refreshSetupStatuses,
    skipSetupFlag,
  ]);

  useEffect(() => {
    if (steps.some(step => step.key === currentStepKey)) {
      return;
    }
    setCurrentStepKey(steps[0]?.key ?? 'gemini');
  }, [currentStepKey, steps]);

  useEffect(() => {
    setNextValidationMessage(null);
  }, [currentStepKey, isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setGeminiTerminalWindowId(null);
      setGeminiErrorMessage(null);
      setGeminiLaunching(false);
      geminiAutoLaunchAttemptedRef.current = false;
    }
  }, [isOpen]);

  const sendGeminiAuthSequence = useCallback(
    (reason: 'initial' | 'retry') => {
      const lineBreak = isWindows ? '\r\n' : '\r';
      const commands = ['', '', '/auth', 'auth', ''];
      const baseDelay = reason === 'retry' ? 120 : 220;
      const stepDelay = isWindows ? 420 : 320;

      commands.forEach((command, index) => {
        const payload = command ? `${command}${lineBreak}` : lineBreak;
        setTimeout(
          () => {
            geminiTerminalState.sendInput?.(payload);
          },
          baseDelay + index * stepDelay
        );
      });

      if (isWindows) {
        setTimeout(
          () => {
            geminiTerminalState.sendInput?.(lineBreak);
          },
          baseDelay + commands.length * stepDelay + 650
        );
      }
    },
    [geminiTerminalState.sendInput, isWindows]
  );

  useEffect(() => {
    if (!isOpen || currentStepKey !== 'gemini' || !geminiTerminalWindowId) {
      return;
    }
    const timer = setTimeout(() => {
      sendGeminiAuthSequence('initial');
    }, 450);
    return () => clearTimeout(timer);
  }, [currentStepKey, geminiTerminalWindowId, isOpen, sendGeminiAuthSequence]);

  useEffect(() => {
    if (!isOpen || currentStepKey !== 'gemini' || geminiTerminalState.status !== 'ended') {
      return;
    }
    void checkGeminiReady();
  }, [checkGeminiReady, currentStepKey, geminiTerminalState.status, isOpen]);

  useEffect(() => {
    return () => {
      if (chromeJsPollingRef.current) {
        clearInterval(chromeJsPollingRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!chromeExtensionStatus?.extensionInstalled || !chromeExtensionStatus?.connected) {
      return;
    }
    const timer = setInterval(() => {
      void refreshChromeExtensionStatus();
    }, 60000);
    return () => clearInterval(timer);
  }, [
    chromeExtensionStatus?.connected,
    chromeExtensionStatus?.extensionInstalled,
    refreshChromeExtensionStatus,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const refreshOnFocus = () => {
      if (currentStepKey === 'chrome-extension') {
        void refreshChromeExtensionStatus();
      } else if (currentStepKey === 'gemini') {
        void checkGeminiReady();
      }
    };

    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [checkGeminiReady, currentStepKey, isOpen, refreshChromeExtensionStatus]);

  const handleStartGeminiQuickStart = useCallback(
    async (options?: { manual?: boolean }) => {
      if (geminiLaunching) {
        return;
      }
      const isManualRetry = options?.manual === true;
      if (!isManualRetry) {
        geminiAutoLaunchAttemptedRef.current = true;
      }
      setGeminiLaunching(true);
      setGeminiErrorMessage(null);
      setGeminiTerminalWindowId(null);
      try {
        await primeGeminiProviderDefaults();
        const response = await typedApi.post(
          '/system/setup/providers/{providerId}/login-terminal',
          { mode: isManualRetry ? 'relogin' : 'login' },
          { params: { providerId: 'gemini' } }
        );

        if (!response?.success || !response?.data) {
          throw new Error(response?.error || 'Unable to launch Gemini CLI login.');
        }

        const windowId = response.data.windowId ?? response.data.sessionId ?? null;
        if (!windowId) {
          throw new Error('Gemini login terminal did not return a valid window ID.');
        }
        setGeminiTerminalWindowId(windowId);

        // Force-open a visible terminal window for the login flow so users always see it launch.
        try {
          await typedApi.post(
            '/terminal/sessions/{sessionId}/open-window',
            { displayName: 'Gemini Login' },
            { params: { sessionId: windowId } }
          );
        } catch (openError) {
          console.warn(
            '[UnifiedSetupWizard] Failed to open visible Gemini terminal window:',
            openError
          );
        }
      } catch (error) {
        const baseMessage =
          (error as Error)?.message || 'Unable to launch Gemini CLI login. Please try again.';
        const windowsHint =
          isWindows && !/retry/i.test(baseMessage)
            ? ' If this keeps failing on Windows, restart the app and retry.'
            : '';
        setGeminiErrorMessage(`${baseMessage}${windowsHint}`);
      } finally {
        setGeminiLaunching(false);
      }
    },
    [geminiLaunching, isWindows, primeGeminiProviderDefaults]
  );

  useEffect(() => {
    if (
      !isOpen ||
      currentStepKey !== 'gemini' ||
      geminiReady ||
      geminiTerminalWindowId ||
      geminiAutoLaunchAttemptedRef.current
    ) {
      return;
    }
    void handleStartGeminiQuickStart();
  }, [currentStepKey, geminiReady, geminiTerminalWindowId, handleStartGeminiQuickStart, isOpen]);

  const handleOpenChromeWebStore = useCallback(async () => {
    try {
      await window.electronAPI?.openExternal?.(CHROME_EXTENSION_STORE_URL);
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to open Chrome Web Store:', error);
    }
  }, []);

  const handleCopyChromeWebStoreUrl = useCallback(async () => {
    try {
      await copyToClipboard(CHROME_EXTENSION_STORE_URL);
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to copy Chrome Web Store URL:', error);
    }
  }, []);

  const getChromeExtensionDetailsUrl = useCallback(() => {
    const extensionId = chromeExtensionStatus?.extensionId || CHROME_EXTENSION_STORE_ID;
    return `chrome://extensions/?id=${extensionId}`;
  }, [chromeExtensionStatus?.extensionId]);

  const handleOpenChromeExtensionDetails = useCallback(async () => {
    const detailsUrl = getChromeExtensionDetailsUrl();
    try {
      if (isWindows) {
        await window.electronAPI?.openExternal?.(detailsUrl);
      } else {
        await typedApi.post('/system/chrome-extension-open-page', {
          extensionId: chromeExtensionStatus?.extensionId || CHROME_EXTENSION_STORE_ID,
        } as never);
      }
    } catch {
      await window.electronAPI?.openExternal?.(detailsUrl);
    }
    setTimeout(() => {
      void refreshChromeExtensionStatus();
    }, 900);
    setTimeout(() => {
      void refreshChromeExtensionStatus();
    }, 2500);
  }, [
    chromeExtensionStatus?.extensionId,
    getChromeExtensionDetailsUrl,
    isWindows,
    refreshChromeExtensionStatus,
  ]);

  const handleCopyChromeExtensionDetailsUrl = useCallback(async () => {
    try {
      await copyToClipboard(getChromeExtensionDetailsUrl());
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to copy extension details URL:', error);
    }
  }, [getChromeExtensionDetailsUrl]);

  const handleCopyChromeExtensionsUrl = useCallback(async () => {
    try {
      await copyToClipboard('chrome://extensions/');
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to copy chrome://extensions URL:', error);
    }
  }, []);

  const handleOpenChromeExtensionsPage = useCallback(async () => {
    if (isWindows) {
      return;
    }
    try {
      await typedApi.post('/system/chrome-extension-open-page', undefined as never);
    } catch {
      await window.electronAPI?.openExternal?.('chrome://extensions/');
    }
  }, [isWindows]);

  const handleDownloadEnterpriseBundle = useCallback(async () => {
    if (chromeExtensionDownloadBusy) {
      return;
    }
    setChromeExtensionDownloadBusy(true);
    try {
      await typedApi.post('/system/chrome-extension-download', undefined as never);
      setEnterpriseMaintenanceSkipped(true);
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Chrome extension download failed:', error);
    } finally {
      setChromeExtensionDownloadBusy(false);
    }
  }, [chromeExtensionDownloadBusy]);

  const handleStartChromeJsSetup = useCallback(async () => {
    try {
      await typedApi.post('/system/chrome-js-access-setup', undefined as never);
      setChromeJsPolling(true);

      if (chromeJsPollingRef.current) {
        clearInterval(chromeJsPollingRef.current);
      }

      chromeJsPollingRef.current = setInterval(async () => {
        const status = await checkChromeJsStatus();
        if (status.jsAccessEnabled) {
          if (chromeJsPollingRef.current) {
            clearInterval(chromeJsPollingRef.current);
            chromeJsPollingRef.current = null;
          }
          setChromeJsPolling(false);
        }
      }, 1500);
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Chrome JS setup failed:', error);
    }
  }, [checkChromeJsStatus]);

  const handleEnableSmartSummons = useCallback(() => {
    setSmartSummonsSkipped(false);
    void setWakeWordSummonEnabled(true);
  }, [setWakeWordSummonEnabled]);

  const handleOpenIosStore = useCallback(async () => {
    setAnywhereAccessMobileSkipped(true);
    try {
      await window.electronAPI?.openExternal?.(IOS_APP_STORE_URL);
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to open iOS App Store URL:', error);
    }
  }, []);

  const handleOpenAndroidStore = useCallback(async () => {
    setAnywhereAccessMobileSkipped(true);
    try {
      await window.electronAPI?.openExternal?.(ANDROID_PLAY_STORE_URL);
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to open Google Play URL:', error);
    }
  }, []);

  const canGoBack = stepIndex > 0;
  const isLastStep = stepIndex >= steps.length - 1;

  const handleBack = useCallback(() => {
    if (!canGoBack) {
      return;
    }
    setCurrentStepKey(steps[stepIndex - 1].key);
  }, [canGoBack, stepIndex, steps]);

  const handleNext = useCallback(async () => {
    setNextValidationMessage(null);
    setNextPending(true);
    try {
      if (currentStepKey === 'gemini') {
        const ready = await checkGeminiReady();
        if (!ready) {
          setNextValidationMessage('Complete Gemini quick start before continuing.');
          return;
        }
      }

      if (currentStepKey === 'chrome-extension' && !showChromeJsFallbackStep) {
        const status = await refreshChromeExtensionStatus();
        if (shouldShowChromeExtensionSetup(status)) {
          setNextValidationMessage('Finish Chrome extension setup before continuing.');
          return;
        }
      }

      if (currentStepKey === 'chrome-js-fallback') {
        const status = await checkChromeJsStatus();
        if (!status.jsAccessEnabled) {
          setNextValidationMessage('Enable JavaScript from Apple Events before continuing.');
          return;
        }
      }

      if (currentStepKey === 'smart-summons' && !wakeWordSummonEnabled) {
        setSmartSummonsSkipped(true);
      }

      if (currentStepKey === 'anywhere-access-mobile' && !anywhereAccessMobileSkipped) {
        setAnywhereAccessMobileSkipped(true);
      }

      if (currentStepKey === 'enterprise-extension' && !enterpriseMaintenanceSkipped) {
        setEnterpriseMaintenanceSkipped(true);
      }

      if (isLastStep) {
        setIsOpen(false);
        return;
      }

      const nextStep = steps[stepIndex + 1];
      if (nextStep) {
        setCurrentStepKey(nextStep.key);
      }
    } finally {
      setNextPending(false);
    }
  }, [
    anywhereAccessMobileSkipped,
    checkChromeJsStatus,
    checkGeminiReady,
    currentStepKey,
    enterpriseMaintenanceSkipped,
    isLastStep,
    refreshChromeExtensionStatus,
    shouldShowChromeExtensionSetup,
    showChromeJsFallbackStep,
    stepIndex,
    steps,
    wakeWordSummonEnabled,
  ]);

  const currentStepContent = useMemo(() => {
    switch (currentStepKey) {
      case 'gemini':
        return (
          <GeminiQuickStartStep
            isReady={geminiReady}
            isLaunching={geminiLaunching}
            errorMessage={geminiErrorMessage}
            onRetryStart={() => {
              void handleStartGeminiQuickStart({ manual: true });
            }}
          />
        );
      case 'chrome-extension':
        return (
          <ChromeExtensionStep
            isWindows={isWindows}
            isReady={isChromeExtensionReady}
            statusNote={chromeExtensionStatusNote}
            onOpenWebStore={() => {
              void handleOpenChromeWebStore();
            }}
            onCopyWebStore={() => {
              void handleCopyChromeWebStoreUrl();
            }}
            onOpenDetails={() => {
              void handleOpenChromeExtensionDetails();
            }}
            onCopyDetails={() => {
              void handleCopyChromeExtensionDetailsUrl();
            }}
            onRefreshStatus={() => {
              void refreshChromeExtensionStatus();
            }}
            onEnableFallback={() => {
              setShowChromeJsFallbackStep(true);
              setCurrentStepKey('chrome-js-fallback');
              void checkChromeJsStatus();
            }}
          />
        );
      case 'chrome-js-fallback':
        return (
          <ChromeJsFallbackStep
            chromeInstalled={chromeJsStatus.chromeInstalled}
            jsAccessEnabled={chromeJsStatus.jsAccessEnabled}
            isPolling={chromeJsPolling}
            onOpenSetup={() => {
              void handleStartChromeJsSetup();
            }}
            onRefreshStatus={() => {
              void checkChromeJsStatus();
            }}
          />
        );
      case 'smart-summons':
        return (
          <SmartSummonsStep
            enabled={wakeWordSummonEnabled}
            skipped={smartSummonsSkipped}
            onEnable={handleEnableSmartSummons}
            advanceLabel={isLastStep ? 'Finish setup' : 'Continue'}
          />
        );
      case 'anywhere-access-mobile':
        return (
          <AnywhereAccessMobileStep
            acknowledged={anywhereAccessMobileSkipped}
            advanceLabel={isLastStep ? 'Finish setup' : 'Continue'}
            onOpenIos={() => {
              void handleOpenIosStore();
            }}
            onOpenAndroid={() => {
              void handleOpenAndroidStore();
            }}
          />
        );
      case 'enterprise-extension':
        return (
          <EnterpriseExtensionMaintenanceStep
            isWindows={isWindows}
            isDownloading={chromeExtensionDownloadBusy}
            statusNote={chromeExtensionStatusNote}
            onDownloadExtension={() => {
              void handleDownloadEnterpriseBundle();
            }}
            onOpenExtensionsPage={() => {
              void handleOpenChromeExtensionsPage();
            }}
            onCopyExtensionsUrl={() => {
              void handleCopyChromeExtensionsUrl();
            }}
            onOpenDetails={() => {
              void handleOpenChromeExtensionDetails();
            }}
            onCopyDetails={() => {
              void handleCopyChromeExtensionDetailsUrl();
            }}
            onRefreshStatus={() => {
              setEnterpriseMaintenanceSkipped(true);
              void refreshChromeExtensionStatus();
            }}
          />
        );
      default:
        return null;
    }
  }, [
    anywhereAccessMobileSkipped,
    checkChromeJsStatus,
    chromeExtensionDownloadBusy,
    chromeExtensionStatusNote,
    chromeJsPolling,
    chromeJsStatus.chromeInstalled,
    chromeJsStatus.jsAccessEnabled,
    currentStepKey,
    geminiErrorMessage,
    geminiLaunching,
    geminiReady,
    handleCopyChromeExtensionDetailsUrl,
    handleCopyChromeExtensionsUrl,
    handleCopyChromeWebStoreUrl,
    handleDownloadEnterpriseBundle,
    handleEnableSmartSummons,
    handleOpenAndroidStore,
    handleOpenChromeExtensionDetails,
    handleOpenChromeExtensionsPage,
    handleOpenChromeWebStore,
    handleOpenIosStore,
    handleStartChromeJsSetup,
    handleStartGeminiQuickStart,
    isChromeExtensionReady,
    isLastStep,
    isWindows,
    refreshChromeExtensionStatus,
    smartSummonsSkipped,
    wakeWordSummonEnabled,
  ]);

  return (
    <SetupWizardDialog
      isOpen={isOpen}
      onClose={() => {
        setIsOpen(false);
        setNextValidationMessage(null);
      }}
      steps={steps}
      currentStepKey={currentStepKey}
      completedSteps={completedSteps}
      onSelectStep={stepKey => {
        setCurrentStepKey(stepKey);
        setNextValidationMessage(null);
      }}
      onBack={handleBack}
      onNext={handleNext}
      canGoBack={canGoBack}
      isLastStep={isLastStep}
      nextPending={nextPending}
      nextValidationMessage={nextValidationMessage}
    >
      {currentStepContent}
    </SetupWizardDialog>
  );
}
