/* eslint-disable max-lines */
import { typedApi } from '@/api/desktop-api';
import { useStandaloneTerminalStream } from '@/components/terminal/useStandaloneTerminalStream';
import { copyToClipboard } from '@/utils/urlUtils';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';

import { useProviderSettingsStore as providerSettingsStore } from '../../../stores/providerSettingsStore';
import { isProviderAuthenticated } from '../../../utils/providerAuth';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
  providerSupportsVision,
} from '../../../utils/providerSettings';
import { fetchProviderSetupStatus } from '../../../utils/setupChecks';
import { type ProviderSelectorOption } from '../../chat/shared/ProviderSelectorChips';
import { SetupWizardDialog } from './SetupWizardDialog';
import { AnywhereAccessMobileStep } from './steps/AnywhereAccessMobileStep';
import { ChromeExtensionStep } from './steps/ChromeExtensionStep';
import { ChromeJsFallbackStep } from './steps/ChromeJsFallbackStep';
import { EnterpriseExtensionMaintenanceStep } from './steps/EnterpriseExtensionMaintenanceStep';
import { GeminiQuickStartStep } from './steps/GeminiQuickStartStep';
import { ProviderSelectionStep } from './steps/ProviderSelectionStep';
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
const SETUP_PROVIDER_ORDER: Provider[] = ['gemini', 'codex', 'claude', 'qwen', 'ollama'];
const CLI_AUTH_COMMANDS: Partial<Record<Provider, string[]>> = {
  gemini: ['', '/auth', ''],
  codex: ['/login', 'login'],
  claude: ['', '', '', '/login', ''],
  qwen: ['', '', '/auth', ''],
};

export function UnifiedSetupWizard({
  initialSetupChecked,
  dependencyInstallChecked,
  skipSetupFlag,
  isWindows,
}: UnifiedSetupWizardProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [currentStepKey, setCurrentStepKey] = useState<UnifiedSetupStepKey>('provider-selection');

  const chatProviderSetting = providerSettingsStore(state => state.chatProvider);
  const [selectedProvider, setSelectedProvider] = useState<Provider>(
    chatProviderSetting ?? 'gemini'
  );
  const [providerConfigured, setProviderConfigured] = useState(Boolean(chatProviderSetting));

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
  const toolApprovalMode = providerSettingsStore(state => state.toolApprovalMode);
  const setToolApprovalMode = providerSettingsStore(state => state.setToolApprovalMode);
  const showEnterpriseExtensionSetup = providerSettingsStore(
    state => state.showEnterpriseExtensionSetup
  );

  const providerOptions = useMemo<ProviderSelectorOption[]>(
    () =>
      SETUP_PROVIDER_ORDER.map(provider => ({
        value: provider,
        label: providerDisplayLabel(provider),
      })),
    []
  );
  const selectedProviderLabel = useMemo(
    () => providerDisplayLabel(selectedProvider),
    [selectedProvider]
  );
  const selectedProviderRequiresCliAuth = Boolean(CLI_AUTH_COMMANDS[selectedProvider]);

  const geminiTerminalState = useStandaloneTerminalStream({
    windowId: geminiTerminalWindowId,
    enabled: isOpen && currentStepKey === 'provider-selection' && Boolean(geminiTerminalWindowId),
  });

  const primeGeminiProviderDefaults = useCallback(async () => {
    const existingStatus = await fetchProviderSetupStatus().catch(() => null);
    const existingSettings = existingStatus?.providerSettings ?? null;
    const supportsVision = providerSupportsVision(selectedProvider);
    const hasExistingChatModel =
      existingSettings?.chatProvider === selectedProvider &&
      typeof existingSettings.chatModel === 'string' &&
      existingSettings.chatModel.trim().length > 0;
    const hasExistingVisionModel =
      existingSettings?.visionProvider === selectedProvider &&
      typeof existingSettings.visionModel === 'string' &&
      existingSettings.visionModel.trim().length > 0;

    await typedApi.put('/system/user-settings', {
      providerSettings: {
        chatProvider: selectedProvider,
        chatModel: hasExistingChatModel
          ? (existingSettings?.chatModel ?? '')
          : (getDefaultModelForProvider(selectedProvider) ?? ''),
        visionProvider: supportsVision ? selectedProvider : null,
        visionModel: supportsVision
          ? hasExistingVisionModel
            ? (existingSettings?.visionModel ?? '')
            : (getDefaultVisionModelForProvider(selectedProvider) ?? '')
          : null,
      },
    });
    setProviderConfigured(true);
  }, [selectedProvider]);

  const checkGeminiReady = useCallback(async () => {
    try {
      const providerStatus = await fetchProviderSetupStatus();
      const configuredProvider = providerStatus.providerSettings?.chatProvider ?? null;
      const effectiveProvider = configuredProvider ?? selectedProvider;

      if (configuredProvider && configuredProvider !== selectedProvider) {
        setSelectedProvider(configuredProvider);
      }

      const isConfigured = configuredProvider === effectiveProvider;
      setProviderConfigured(Boolean(configuredProvider));

      const chatReady =
        isConfigured && isProviderAuthenticated(effectiveProvider, providerStatus.cliStatus);
      const visionProvider =
        providerStatus.providerSettings?.visionProvider ??
        (providerSupportsVision(effectiveProvider) ? effectiveProvider : null);
      const visionReady =
        !visionProvider || !providerSupportsVision(visionProvider)
          ? true
          : isProviderAuthenticated(visionProvider, providerStatus.cliStatus);

      let ready = chatReady && visionReady;
      if (ready && effectiveProvider === 'gemini') {
        const credentialsResponse = await typedApi.get(
          '/system/setup/providers/gemini/credentials'
        );
        ready = Boolean(credentialsResponse?.data?.exists);
      }

      setGeminiReady(ready);
      return ready;
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to check selected provider status:', error);
      return false;
    }
  }, [selectedProvider]);

  const checkSelectedProviderConnected = useCallback(async (): Promise<boolean> => {
    try {
      const providerStatus = await fetchProviderSetupStatus();
      const connected = isProviderAuthenticated(selectedProvider, providerStatus.cliStatus);
      if (!connected) {
        return false;
      }
      if (selectedProvider !== 'gemini') {
        return true;
      }
      const credentialsResponse = await typedApi.get('/system/setup/providers/gemini/credentials');
      return Boolean(credentialsResponse?.data?.exists);
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to check selected provider connection:', error);
      return false;
    }
  }, [selectedProvider]);

  const getChromeExtensionSetupBlocker = useCallback((status?: any): string | null => {
    if (!status?.chromeInstalled) {
      return null;
    }
    if (!status?.extensionInstalled) {
      return 'Detected: extension is not installed in Chrome yet.';
    }
    if (!status?.connected) {
      if (status?.nativeHostManifestExists === false) {
        return 'Detected: the desktop bridge is not installed yet. Click Verify setup, then reopen Chrome.';
      }
      return 'Detected: extension is not connected to the desktop app yet. Keep Chrome open, then click Verify setup.';
    }

    const lastError =
      typeof status?.userScriptsLastError === 'string' ? status.userScriptsLastError.trim() : '';

    if (status?.userScriptsSupported === false) {
      return lastError
        ? `Detected: user scripts are disabled in Chrome. ${lastError}`
        : 'Detected: user scripts are disabled in Chrome.';
    }

    if (status?.userScriptsEnabled === false) {
      return lastError
        ? `Detected: user scripts are not enabled yet. ${lastError}`
        : 'Detected: user scripts are supported, but not enabled yet.';
    }

    return null;
  }, []);

  const shouldShowChromeExtensionSetup = useCallback(
    (status?: any) => {
      return Boolean(getChromeExtensionSetupBlocker(status));
    },
    [getChromeExtensionSetupBlocker]
  );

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
    const [nextGeminiReady, nextChromeStatus, nextProviderSetupStatus] = await Promise.all([
      checkGeminiReady(),
      refreshChromeExtensionStatus(),
      fetchProviderSetupStatus(),
    ]);
    const nextChromeJs = showChromeJsFallbackStep ? await checkChromeJsStatus() : chromeJsStatus;
    const nextProviderConfigured = Boolean(nextProviderSetupStatus.providerSettings?.chatProvider);
    setProviderConfigured(nextProviderConfigured);

    return {
      providerConfigured: nextProviderConfigured,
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
    const blocker = getChromeExtensionSetupBlocker(chromeExtensionStatus);
    if (blocker) {
      return blocker;
    }
    if (chromeExtensionStatus?.extensionInstalled) {
      return 'Detected: extension is connected and user scripts are enabled.';
    }
    return null;
  }, [chromeExtensionStatus, getChromeExtensionSetupBlocker]);

  const steps = useMemo<UnifiedSetupStepDefinition[]>(() => {
    const result: UnifiedSetupStepDefinition[] = [
      {
        key: 'provider-selection',
        label: 'LLM provider',
        description: `Choose and connect your primary chat provider (${selectedProviderLabel}).`,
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
      label: 'Preferences',
      description: 'Set wake word smart summon and tool approval permissions.',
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
  }, [isWindows, selectedProviderLabel, showChromeJsFallbackStep, showEnterpriseExtensionSetup]);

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
      completed.add('provider-selection');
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
      providerConfigured: boolean;
      geminiReady: boolean;
      chromeNeedsSetup: boolean;
      chromeJsReady: boolean;
    }): UnifiedSetupStepKey | null => {
      const source = status ?? {
        providerConfigured,
        geminiReady,
        chromeNeedsSetup: !isChromeExtensionReady,
        chromeJsReady: isChromeJsReady,
      };

      if (!source.geminiReady) {
        return 'provider-selection';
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
      const target = options?.step ?? determineInitialStep(status) ?? 'provider-selection';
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
    if (isOpen) {
      return;
    }
    if (chatProviderSetting) {
      setSelectedProvider(chatProviderSetting);
      setProviderConfigured(true);
      return;
    }
    setProviderConfigured(false);
  }, [chatProviderSetting, isOpen]);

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
    setCurrentStepKey(steps[0]?.key ?? 'provider-selection');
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
      const commands = CLI_AUTH_COMMANDS[selectedProvider];
      if (!commands || commands.length === 0) {
        return;
      }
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
    [geminiTerminalState.sendInput, isWindows, selectedProvider]
  );

  useEffect(() => {
    if (!isOpen || currentStepKey !== 'provider-selection' || !geminiTerminalWindowId) {
      return;
    }
    const timer = setTimeout(() => {
      sendGeminiAuthSequence('initial');
    }, 450);
    return () => clearTimeout(timer);
  }, [currentStepKey, geminiTerminalWindowId, isOpen, sendGeminiAuthSequence]);

  useEffect(() => {
    if (
      !isOpen ||
      currentStepKey !== 'provider-selection' ||
      geminiTerminalState.status !== 'ended'
    ) {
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
      } else if (currentStepKey === 'provider-selection') {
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
        const alreadyConnected = await checkSelectedProviderConnected();
        if (alreadyConnected) {
          setGeminiReady(true);
          return;
        }
        if (!selectedProviderRequiresCliAuth) {
          await checkGeminiReady();
          return;
        }

        const response = await typedApi.post(
          '/system/setup/providers/{providerId}/login-terminal',
          { mode: isManualRetry ? 'relogin' : 'login' },
          { params: { providerId: selectedProvider } }
        );

        if (!response?.success || !response?.data) {
          throw new Error(response?.error || `Unable to launch ${selectedProviderLabel} login.`);
        }

        const windowId = response.data.windowId ?? response.data.sessionId ?? null;
        if (!windowId) {
          throw new Error(
            `${selectedProviderLabel} login terminal did not return a valid window ID.`
          );
        }
        setGeminiTerminalWindowId(windowId);
      } catch (error) {
        const baseMessage =
          (error as Error)?.message ||
          `Unable to launch ${selectedProviderLabel} login. Please try again.`;
        const windowsHint =
          isWindows && !/retry/i.test(baseMessage)
            ? ' If this keeps failing on Windows, restart the app and retry.'
            : '';
        setGeminiErrorMessage(`${baseMessage}${windowsHint}`);
      } finally {
        setGeminiLaunching(false);
      }
    },
    [
      checkSelectedProviderConnected,
      checkGeminiReady,
      geminiLaunching,
      isWindows,
      primeGeminiProviderDefaults,
      selectedProvider,
      selectedProviderLabel,
      selectedProviderRequiresCliAuth,
    ]
  );

  useEffect(() => {
    if (
      !isOpen ||
      currentStepKey !== 'provider-selection' ||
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

  const handleSetSmartSummonsEnabled = useCallback(
    (enabled: boolean) => {
      setSmartSummonsSkipped(false);
      void setWakeWordSummonEnabled(enabled);
    },
    [setWakeWordSummonEnabled]
  );

  const handleSetSmartSummonsApprovalMode = useCallback(
    (mode: 'all' | 'read_only') => {
      void setToolApprovalMode(mode);
    },
    [setToolApprovalMode]
  );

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
      if (currentStepKey === 'provider-selection') {
        await primeGeminiProviderDefaults();
        setGeminiReady(false);
        setGeminiErrorMessage(null);
        setGeminiTerminalWindowId(null);
        geminiAutoLaunchAttemptedRef.current = false;

        const ready = await checkGeminiReady();
        if (!ready) {
          const guidance = selectedProviderRequiresCliAuth
            ? `Complete ${selectedProviderLabel} sign-in before continuing.`
            : `Unable to configure ${selectedProviderLabel}. Check your local setup and try again.`;
          setNextValidationMessage(guidance);
          return;
        }
      }

      if (currentStepKey === 'chrome-extension' && !showChromeJsFallbackStep) {
        const status = await refreshChromeExtensionStatus();
        const blocker = getChromeExtensionSetupBlocker(status);
        if (blocker) {
          const isSoftConnectionBlocker =
            Boolean(status?.extensionInstalled) &&
            status?.connected === false &&
            status?.nativeHostManifestExists !== false;
          if (!isSoftConnectionBlocker) {
            setNextValidationMessage(`Finish Chrome extension setup before continuing. ${blocker}`);
            return;
          }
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
    getChromeExtensionSetupBlocker,
    isLastStep,
    primeGeminiProviderDefaults,
    refreshChromeExtensionStatus,
    selectedProviderLabel,
    selectedProviderRequiresCliAuth,
    showChromeJsFallbackStep,
    stepIndex,
    steps,
    wakeWordSummonEnabled,
  ]);

  const currentStepContent = useMemo(() => {
    switch (currentStepKey) {
      case 'provider-selection':
        return (
          <div className="flex h-full flex-col gap-5">
            <ProviderSelectionStep
              selectedProvider={selectedProvider}
              providerOptions={providerOptions}
              onSelectProvider={provider => {
                setSelectedProvider(provider);
                setProviderConfigured(false);
                setGeminiReady(false);
                setGeminiErrorMessage(null);
                setGeminiTerminalWindowId(null);
                geminiAutoLaunchAttemptedRef.current = false;
              }}
            />
            <div className="h-px w-full bg-slate-700/70" />
            <GeminiQuickStartStep
              provider={selectedProvider}
              requiresAuth={selectedProviderRequiresCliAuth}
              isReady={geminiReady}
              isLaunching={geminiLaunching}
              errorMessage={geminiErrorMessage}
              onRetryStart={() => {
                void handleStartGeminiQuickStart({ manual: true });
              }}
            />
          </div>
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
            wakeWordEnabled={wakeWordSummonEnabled}
            approvalMode={toolApprovalMode === 'read_only' ? 'read_only' : 'all'}
            onWakeWordEnabledChange={handleSetSmartSummonsEnabled}
            onApprovalModeChange={handleSetSmartSummonsApprovalMode}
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
    handleSetSmartSummonsApprovalMode,
    handleSetSmartSummonsEnabled,
    handleOpenAndroidStore,
    handleOpenChromeExtensionDetails,
    handleOpenChromeExtensionsPage,
    handleOpenChromeWebStore,
    handleOpenIosStore,
    handleStartChromeJsSetup,
    handleStartGeminiQuickStart,
    isChromeExtensionReady,
    isWindows,
    providerOptions,
    refreshChromeExtensionStatus,
    selectedProvider,
    selectedProviderRequiresCliAuth,
    toolApprovalMode,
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
