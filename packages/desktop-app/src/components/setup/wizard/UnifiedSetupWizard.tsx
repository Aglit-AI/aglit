/* eslint-disable max-lines */
import { typedApi } from '@/api/desktop-api';
import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { copyToClipboard } from '@/utils/urlUtils';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';

import { usePendingBooleanOverride } from '../../../hooks/usePendingBooleanOverride';
import { useProviderAuthFlow } from '../../../hooks/useProviderAuthFlow';
import { type TaskTrigger, useTasks, useUpdateTask } from '../../../hooks/useTasks';
import {
  DAILY_GLINT_SYSTEM_TASK_KEY,
  buildDailySixAmTrigger,
  ensureDailyPersonalizationTask,
  getLocalIsoDate,
  isDailySixAmTrigger,
  removeTimeTriggers,
} from '../../../personalization/personalization-tasks';
import { useProviderSettingsStore as providerSettingsStore } from '../../../stores/providerSettingsStore';
import { isProviderAuthenticated } from '../../../utils/providerAuth';
import { DEFAULT_MODEL_SELECTION, providerSupportsVision } from '../../../utils/providerSettings';
import { fetchProviderSetupStatus } from '../../../utils/setupChecks';
import { type ProviderSelectorOption } from '../../chat/shared/ProviderSelectorChips';
import { SetupWizardDialog } from './SetupWizardDialog';
import {
  canStartProviderQuickStartLaunch,
  resolveProviderQuickStartLaunchMode,
} from './providerAuthLaunchPolicy';
import { AnywhereAccessMobileStep } from './steps/AnywhereAccessMobileStep';
import { ChromeExtensionStep } from './steps/ChromeExtensionStep';
import { ChromeJsFallbackStep } from './steps/ChromeJsFallbackStep';
import {
  type DesktopPermissionCard,
  type DesktopPermissionStatus,
  DesktopPermissionsStep,
} from './steps/DesktopPermissionsStep';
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

type MacOSPermissionsStatus = {
  supported: boolean;
  accessibility: DesktopPermissionStatus;
  screenRecording: DesktopPermissionStatus;
  photos: DesktopPermissionStatus;
  camera: DesktopPermissionStatus;
  microphone: DesktopPermissionStatus;
  appleEvents: DesktopPermissionStatus;
  localNetwork: DesktopPermissionStatus;
  bluetooth: DesktopPermissionStatus;
  filesAndFolders: DesktopPermissionStatus;
  networkVolumes: DesktopPermissionStatus;
  removableVolumes: DesktopPermissionStatus;
};

type SetupPermissionKind =
  | 'screen-recording'
  | 'accessibility'
  | 'photos'
  | 'camera'
  | 'microphone'
  | 'apple-events'
  | 'local-network'
  | 'bluetooth'
  | 'files-and-folders'
  | 'network-volumes'
  | 'removable-volumes';

const CHROME_EXTENSION_STORE_URL =
  'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const CHROME_EXTENSION_STORE_ID = 'bbobmchijgohbkajmidhccpdgmdfinno';
const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';
const SETUP_PROVIDER_ORDER: Provider[] = [
  'aglit',
  'gemini',
  'codex',
  'claude',
  'qwen',
  'copilot',
  'ollama',
];
const CLI_AUTH_PROVIDERS: Provider[] = ['gemini', 'copilot', 'codex', 'claude', 'qwen'];
const DEFAULT_MACOS_PERMISSIONS_STATUS: MacOSPermissionsStatus = {
  supported: false,
  accessibility: 'unknown',
  screenRecording: 'unknown',
  photos: 'unknown',
  camera: 'unknown',
  microphone: 'unknown',
  appleEvents: 'unknown',
  localNetwork: 'unknown',
  bluetooth: 'unknown',
  filesAndFolders: 'unknown',
  networkVolumes: 'unknown',
  removableVolumes: 'unknown',
};

function normalizePermissionStatus(value: unknown): DesktopPermissionStatus {
  if (
    value === 'not-determined' ||
    value === 'granted' ||
    value === 'denied' ||
    value === 'restricted' ||
    value === 'unknown'
  ) {
    return value;
  }
  return 'unknown';
}

export function UnifiedSetupWizard({
  initialSetupChecked,
  dependencyInstallChecked,
  skipSetupFlag,
  isWindows,
}: UnifiedSetupWizardProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [currentStepKey, setCurrentStepKey] = useState<UnifiedSetupStepKey>('provider-selection');
  const isMac = typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin';

  const chatProviderSetting = providerSettingsStore(state => state.chatProvider);
  const [selectedProvider, setSelectedProvider] = useState<Provider>(
    chatProviderSetting ?? 'codex'
  );
  const [providerConfigured, setProviderConfigured] = useState(Boolean(chatProviderSetting));

  const [geminiReady, setGeminiReady] = useState(false);
  const [geminiLaunching, setGeminiLaunching] = useState(false);
  const [geminiErrorMessage, setGeminiErrorMessage] = useState<string | null>(null);

  const [chromeExtensionStatus, setChromeExtensionStatus] = useState<any | null>(null);

  const [showChromeJsFallbackStep, setShowChromeJsFallbackStep] = useState(false);
  const [chromeJsStatus, setChromeJsStatus] = useState<ChromeJsAccessStatus>({
    chromeInstalled: false,
    jsAccessEnabled: true,
  });
  const [chromeJsPolling, setChromeJsPolling] = useState(false);
  const [desktopPermissionsStatus, setDesktopPermissionsStatus] = useState<MacOSPermissionsStatus>(
    DEFAULT_MACOS_PERMISSIONS_STATUS
  );
  const [desktopPermissionPending, setDesktopPermissionPending] = useState<
    Record<SetupPermissionKind, boolean>
  >({
    accessibility: false,
    'screen-recording': false,
    photos: false,
    camera: false,
    microphone: false,
    'apple-events': false,
    'local-network': false,
    bluetooth: false,
    'files-and-folders': false,
    'network-volumes': false,
    'removable-volumes': false,
  });
  const [desktopPermissionMessage, setDesktopPermissionMessage] = useState<string | null>(null);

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
  const agentLearningEnabled = providerSettingsStore(state => state.agentLearningEnabled);
  const setAgentLearningEnabled = providerSettingsStore(state => state.setAgentLearningEnabled);
  const showEnterpriseExtensionSetup = providerSettingsStore(
    state => state.showEnterpriseExtensionSetup
  );
  const { data: tasks = [] } = useTasks({ enabled: isOpen });
  const updateTaskMutation = useUpdateTask();
  const personalizationRefreshTask = useMemo(
    () =>
      tasks.find(
        task =>
          task.isSystemTask === true &&
          typeof task.systemTaskKey === 'string' &&
          task.systemTaskKey.trim().toLowerCase() === DAILY_GLINT_SYSTEM_TASK_KEY
      ) ?? null,
    [tasks]
  );
  const dailyPersonalizationEnabled = useMemo(
    () =>
      personalizationRefreshTask != null &&
      personalizationRefreshTask.status === 'active' &&
      isDailySixAmTrigger(personalizationRefreshTask),
    [personalizationRefreshTask]
  );
  const [optimisticDailyPersonalizationEnabled, setOptimisticDailyPersonalizationEnabled] =
    usePendingBooleanOverride(dailyPersonalizationEnabled, updateTaskMutation.isPending);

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
  const selectedProviderRequiresCliAuth = CLI_AUTH_PROVIDERS.includes(selectedProvider);

  const handleToggleDailyPersonalization = useCallback(
    async (enabled: boolean) => {
      setOptimisticDailyPersonalizationEnabled(enabled);
      try {
        let taskId = personalizationRefreshTask?.id ?? null;
        let taskForUpdate = personalizationRefreshTask;

        if (!taskId) {
          taskId = await ensureDailyPersonalizationTask({ agentId: ROOT_AGENT_ID });
          taskForUpdate = tasks.find(task => task.id === taskId) ?? null;
        }

        const nextTrigger: TaskTrigger[] = enabled
          ? taskForUpdate
            ? (buildDailySixAmTrigger(taskForUpdate, {
                runOnNextAvailability: true,
              }) as TaskTrigger[])
            : [
                {
                  type: 'time',
                  frequency: 'daily',
                  startDate: getLocalIsoDate(),
                  timeOfDay: '06:00',
                  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
                  runOnNextAvailability: true,
                },
              ]
          : taskForUpdate
            ? (removeTimeTriggers(taskForUpdate) as TaskTrigger[])
            : [];

        await updateTaskMutation.mutateAsync({
          taskId,
          skipTouchId: true,
          updates: {
            status: enabled ? 'active' : 'paused',
            trigger: nextTrigger,
            nextRunAt: null,
          },
        });
      } catch (error) {
        console.error('[UnifiedSetupWizard] Failed to update daily personalization task:', error);
      }
    },
    [
      personalizationRefreshTask,
      setOptimisticDailyPersonalizationEnabled,
      tasks,
      updateTaskMutation,
    ]
  );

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
          : DEFAULT_MODEL_SELECTION,
        visionProvider: supportsVision ? selectedProvider : null,
        visionModel: supportsVision
          ? hasExistingVisionModel
            ? (existingSettings?.visionModel ?? '')
            : DEFAULT_MODEL_SELECTION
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
        isConfigured &&
        isProviderAuthenticated(
          effectiveProvider,
          providerStatus.cliStatus,
          providerStatus.providerSettings ?? null
        );
      const visionProvider =
        providerStatus.providerSettings?.visionProvider ??
        (providerSupportsVision(effectiveProvider) ? effectiveProvider : null);
      const visionReady =
        !visionProvider || !providerSupportsVision(visionProvider)
          ? true
          : isProviderAuthenticated(
              visionProvider,
              providerStatus.cliStatus,
              providerStatus.providerSettings ?? null
            );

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
      const connected = isProviderAuthenticated(
        selectedProvider,
        providerStatus.cliStatus,
        providerStatus.providerSettings ?? null
      );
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

  const handleProviderAuthenticated = useCallback(() => {
    void checkGeminiReady();
  }, [checkGeminiReady]);

  const {
    status: providerAuthStatus,
    error: providerAuthError,
    deviceCode: providerAuthDeviceCode,
    verificationUrl: providerAuthVerificationUrl,
    launch: launchProviderAuth,
    reset: resetProviderAuthFlow,
  } = useProviderAuthFlow({
    enabled: isOpen && currentStepKey === 'provider-selection',
    onAuthenticated: handleProviderAuthenticated,
  });
  const providerQuickStartLaunching = geminiLaunching || providerAuthStatus === 'launching';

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

    if (status?.userScriptsConfigured === true) {
      if (status?.userScriptsEnabled === false && lastError) {
        return `Detected: user scripts are enabled in Chrome, but registration failed. ${lastError}`;
      }
      return null;
    }

    if (status?.userScriptsEnabled === false || status?.userScriptsConfigured === false) {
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
        let response = (await typedApi.get('/system/chrome-extension-status')) as any;

        if (response?.extensionInstalled && response?.connected === false) {
          try {
            await (typedApi as any).post('/system/chrome-extension-install-native-host', undefined);
            await new Promise(resolve => setTimeout(resolve, 350));
            response = (await typedApi.get('/system/chrome-extension-status')) as any;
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

  const refreshDesktopPermissionsStatus = useCallback(async (): Promise<MacOSPermissionsStatus> => {
    if (!isMac) {
      setDesktopPermissionsStatus(DEFAULT_MACOS_PERMISSIONS_STATUS);
      return DEFAULT_MACOS_PERMISSIONS_STATUS;
    }

    try {
      const response = await window.electronAPI?.getMacOSPermissionsStatus?.();
      const nextStatus: MacOSPermissionsStatus = {
        supported: Boolean(response?.supported),
        accessibility: normalizePermissionStatus(response?.accessibility),
        screenRecording: normalizePermissionStatus(response?.screenRecording),
        photos: normalizePermissionStatus(response?.photos),
        camera: normalizePermissionStatus(response?.camera),
        microphone: normalizePermissionStatus(response?.microphone),
        appleEvents: normalizePermissionStatus(response?.appleEvents),
        localNetwork: normalizePermissionStatus(response?.localNetwork),
        bluetooth: normalizePermissionStatus(response?.bluetooth),
        filesAndFolders: normalizePermissionStatus(response?.filesAndFolders),
        networkVolumes: normalizePermissionStatus(response?.networkVolumes),
        removableVolumes: normalizePermissionStatus(response?.removableVolumes),
      };
      setDesktopPermissionsStatus(nextStatus);
      return nextStatus;
    } catch (error) {
      console.warn('[UnifiedSetupWizard] Failed to refresh macOS permissions status:', error);
      const fallback: MacOSPermissionsStatus = {
        ...DEFAULT_MACOS_PERMISSIONS_STATUS,
        supported: true,
      };
      setDesktopPermissionsStatus(fallback);
      return fallback;
    }
  }, [isMac]);

  const requestDesktopPermission = useCallback(
    async (permission: SetupPermissionKind) => {
      if (!isMac || !window.electronAPI?.requestMacOSPermission) {
        return;
      }
      setDesktopPermissionMessage(null);
      setDesktopPermissionPending(previous => ({ ...previous, [permission]: true }));
      try {
        const result = await window.electronAPI.requestMacOSPermission(permission);
        if (result?.error) {
          setDesktopPermissionMessage(result.error);
        }
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'Unable to request permission. Please try again.';
        setDesktopPermissionMessage(message);
      } finally {
        setDesktopPermissionPending(previous => ({ ...previous, [permission]: false }));
        await refreshDesktopPermissionsStatus();
      }
    },
    [isMac, refreshDesktopPermissionsStatus]
  );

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
      desktopPermissionsReady: true,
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

  const desktopPermissionCards = useMemo<DesktopPermissionCard[]>(
    () => [
      {
        key: 'accessibility',
        title: 'Accessibility',
        description: 'Needed to click, type, and inspect native app UI.',
        detail:
          'Core desktop automation permission. If skipped now, it will be requested only when a desktop tool needs it.',
        status: desktopPermissionsStatus.accessibility,
        pending: desktopPermissionPending.accessibility,
        requestLabel: 'Request accessibility access',
        onRequest: () => {
          void requestDesktopPermission('accessibility');
        },
        required: true,
      },
      {
        key: 'screen-recording',
        title: 'Screen Recording',
        description: 'Needed for screenshots, visual context, and desktop capture.',
        detail:
          'Core desktop automation permission. If skipped now, it will be requested only when a capture tool needs it.',
        status: desktopPermissionsStatus.screenRecording,
        pending: desktopPermissionPending['screen-recording'],
        requestLabel: 'Request screen recording access',
        onRequest: () => {
          void requestDesktopPermission('screen-recording');
        },
        required: true,
      },
      {
        key: 'photos',
        title: 'Photos Library',
        description: 'Used to load New Chat photo suggestions and photo workflows.',
        detail:
          'Optional. If skipped now, photo suggestions can stay empty until access is granted.',
        status: desktopPermissionsStatus.photos,
        pending: desktopPermissionPending.photos,
        requestLabel: 'Request photos access',
        onRequest: () => {
          void requestDesktopPermission('photos');
        },
      },
      {
        key: 'camera',
        title: 'Camera',
        description: 'Used for camera capture tools and camera-based workflows.',
        detail: 'Optional. Requested only when camera features are used.',
        status: desktopPermissionsStatus.camera,
        pending: desktopPermissionPending.camera,
        requestLabel: 'Request camera access',
        onRequest: () => {
          void requestDesktopPermission('camera');
        },
      },
      {
        key: 'microphone',
        title: 'Microphone',
        description: 'Used for voice capture and audio recording tools.',
        detail: 'Optional. Requested only when microphone features are used.',
        status: desktopPermissionsStatus.microphone,
        pending: desktopPermissionPending.microphone,
        requestLabel: 'Request microphone access',
        onRequest: () => {
          void requestDesktopPermission('microphone');
        },
      },
      {
        key: 'apple-events',
        title: 'Automation (Apple Events)',
        description: 'Allows controlling other apps through macOS Automation.',
        detail: 'Optional. Requested by app-control tools when needed.',
        status: desktopPermissionsStatus.appleEvents,
        pending: desktopPermissionPending['apple-events'],
        requestLabel: 'Request automation access',
        onRequest: () => {
          void requestDesktopPermission('apple-events');
        },
      },
      {
        key: 'local-network',
        title: 'Local Network',
        description: 'Used for smart-home and local device discovery.',
        detail: 'Optional. Requested by network-device tools when needed.',
        status: desktopPermissionsStatus.localNetwork,
        pending: desktopPermissionPending['local-network'],
        requestLabel: 'Request local network access',
        onRequest: () => {
          void requestDesktopPermission('local-network');
        },
      },
      {
        key: 'bluetooth',
        title: 'Bluetooth',
        description: 'Used for Bluetooth smart-home device discovery.',
        detail: 'Optional. Requested by Bluetooth device tools when needed.',
        status: desktopPermissionsStatus.bluetooth,
        pending: desktopPermissionPending.bluetooth,
        requestLabel: 'Request Bluetooth access',
        onRequest: () => {
          void requestDesktopPermission('bluetooth');
        },
      },
      {
        key: 'network-volumes',
        title: 'Network Volumes',
        description: 'Used when tools access mounted network drives.',
        detail: 'Optional. Requested only when network volume access is needed.',
        status: desktopPermissionsStatus.networkVolumes,
        pending: desktopPermissionPending['network-volumes'],
        requestLabel: 'Request network volumes access',
        onRequest: () => {
          void requestDesktopPermission('network-volumes');
        },
      },
      {
        key: 'removable-volumes',
        title: 'Removable Volumes',
        description: 'Used when tools access USB/external removable drives.',
        detail: 'Optional. Requested only when removable volume access is needed.',
        status: desktopPermissionsStatus.removableVolumes,
        pending: desktopPermissionPending['removable-volumes'],
        requestLabel: 'Request removable volumes access',
        onRequest: () => {
          void requestDesktopPermission('removable-volumes');
        },
      },
    ],
    [desktopPermissionPending, desktopPermissionsStatus, requestDesktopPermission]
  );

  const steps = useMemo<UnifiedSetupStepDefinition[]>(() => {
    const result: UnifiedSetupStepDefinition[] = [
      {
        key: 'provider-selection',
        label: 'LLM provider',
        description: `Choose and connect your primary chat provider (${selectedProviderLabel}).`,
      },
      {
        key: 'chrome-extension',
        label: 'Browser extension',
        description: 'Install and enable user scripts.',
      },
    ];

    if (isMac) {
      result.push({
        key: 'desktop-permissions',
        label: 'Desktop permissions',
        description:
          'Optional. Enables high-level app control, richer screen context, and more reliable desktop automation.',
        optional: true,
      });
    }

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
  }, [
    isMac,
    isWindows,
    selectedProviderLabel,
    showChromeJsFallbackStep,
    showEnterpriseExtensionSetup,
  ]);

  const isChromeExtensionReady = useMemo(
    () => showChromeJsFallbackStep || !shouldShowChromeExtensionSetup(chromeExtensionStatus),
    [chromeExtensionStatus, shouldShowChromeExtensionSetup, showChromeJsFallbackStep]
  );

  const isDesktopPermissionsReady = useMemo(() => true, []);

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
    if (isDesktopPermissionsReady) {
      completed.add('desktop-permissions');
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
    isDesktopPermissionsReady,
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
      desktopPermissionsReady: boolean;
      chromeNeedsSetup: boolean;
      chromeJsReady: boolean;
    }): UnifiedSetupStepKey | null => {
      const source = status ?? {
        providerConfigured,
        geminiReady,
        desktopPermissionsReady: isDesktopPermissionsReady,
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
    [
      geminiReady,
      isChromeExtensionReady,
      isChromeJsReady,
      isDesktopPermissionsReady,
      isWindows,
      showChromeJsFallbackStep,
    ]
  );

  const openWizard = useCallback(
    async (options?: OpenSetupWizardOptions) => {
      const status = await refreshSetupStatuses();
      // For first-time setup, initialize smart summons to off unless the user explicitly enables it.
      if (!status.providerConfigured && wakeWordSummonEnabled) {
        await setWakeWordSummonEnabled(false);
      }
      const target = options?.step ?? determineInitialStep(status) ?? 'provider-selection';
      setCurrentStepKey(target);
      setIsOpen(true);
    },
    [determineInitialStep, refreshSetupStatuses, setWakeWordSummonEnabled, wakeWordSummonEnabled]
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
      resetProviderAuthFlow();
      setGeminiErrorMessage(null);
      setGeminiLaunching(false);
      geminiAutoLaunchAttemptedRef.current = false;
    }
  }, [isOpen, resetProviderAuthFlow]);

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
      } else if (currentStepKey === 'desktop-permissions') {
        void refreshDesktopPermissionsStatus();
      }
    };

    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [
    checkGeminiReady,
    currentStepKey,
    isOpen,
    refreshChromeExtensionStatus,
    refreshDesktopPermissionsStatus,
  ]);

  const handleStartGeminiQuickStart = useCallback(
    async (options?: { manual?: boolean }) => {
      const isManualRetry = options?.manual === true;
      if (
        !canStartProviderQuickStartLaunch({
          isManualRetry,
          isLaunching: geminiLaunching,
          authStatus: providerAuthStatus,
        })
      ) {
        return;
      }
      if (!isManualRetry) {
        geminiAutoLaunchAttemptedRef.current = true;
      }
      if (isManualRetry) {
        resetProviderAuthFlow();
      }
      setGeminiLaunching(true);
      setGeminiErrorMessage(null);
      try {
        await primeGeminiProviderDefaults();
        const alreadyConnected = await checkSelectedProviderConnected();
        if (!isManualRetry && alreadyConnected) {
          setGeminiReady(true);
          return;
        }
        if (!selectedProviderRequiresCliAuth) {
          await checkGeminiReady();
          return;
        }
        const launchMode = resolveProviderQuickStartLaunchMode({
          isManualRetry,
          isProviderAuthenticated: alreadyConnected,
        });
        await launchProviderAuth(selectedProvider, launchMode);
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
      launchProviderAuth,
      primeGeminiProviderDefaults,
      providerAuthStatus,
      resetProviderAuthFlow,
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
      providerAuthStatus === 'launching' ||
      providerAuthStatus === 'waiting' ||
      geminiAutoLaunchAttemptedRef.current
    ) {
      return;
    }
    void handleStartGeminiQuickStart();
  }, [currentStepKey, geminiReady, handleStartGeminiQuickStart, isOpen, providerAuthStatus]);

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
    (mode: 'all' | 'read_only' | 'intelligent') => {
      void setToolApprovalMode(mode);
    },
    [setToolApprovalMode]
  );

  const handleSetAgentLearningEnabled = useCallback(
    (enabled: boolean) => {
      void setAgentLearningEnabled(enabled);
    },
    [setAgentLearningEnabled]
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
        resetProviderAuthFlow();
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

      if (currentStepKey === 'desktop-permissions') {
        await refreshDesktopPermissionsStatus();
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
            setNextValidationMessage(
              `Finish browser extension setup before continuing. ${blocker}`
            );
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
    refreshDesktopPermissionsStatus,
    refreshChromeExtensionStatus,
    resetProviderAuthFlow,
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
          <div className="flex h-full flex-col gap-4">
            <ProviderSelectionStep
              selectedProvider={selectedProvider}
              providerOptions={providerOptions}
              onSelectProvider={provider => {
                setSelectedProvider(provider);
                setProviderConfigured(false);
                setGeminiReady(false);
                setGeminiErrorMessage(null);
                resetProviderAuthFlow();
                geminiAutoLaunchAttemptedRef.current = false;
              }}
            />
            <GeminiQuickStartStep
              provider={selectedProvider}
              requiresAuth={selectedProviderRequiresCliAuth}
              isReady={geminiReady}
              isLaunching={providerQuickStartLaunching}
              errorMessage={geminiErrorMessage || providerAuthError}
              deviceCode={providerAuthDeviceCode}
              verificationUrl={providerAuthVerificationUrl}
              onRetryStart={() => {
                void handleStartGeminiQuickStart({ manual: true });
              }}
            />
          </div>
        );
      case 'desktop-permissions':
        return (
          <DesktopPermissionsStep
            permissions={desktopPermissionCards}
            statusMessage={desktopPermissionMessage}
            onRefreshStatus={() => {
              setDesktopPermissionMessage(null);
              void refreshDesktopPermissionsStatus();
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
            wakeWordEnabled={wakeWordSummonEnabled}
            approvalMode={
              toolApprovalMode === 'read_only' || toolApprovalMode === 'intelligent'
                ? toolApprovalMode
                : 'all'
            }
            agentLearningEnabled={agentLearningEnabled}
            dailyPersonalizationEnabled={optimisticDailyPersonalizationEnabled}
            dailyPersonalizationPending={updateTaskMutation.isPending}
            onWakeWordEnabledChange={handleSetSmartSummonsEnabled}
            onApprovalModeChange={handleSetSmartSummonsApprovalMode}
            onAgentLearningEnabledChange={handleSetAgentLearningEnabled}
            onDailyPersonalizationEnabledChange={handleToggleDailyPersonalization}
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
    dailyPersonalizationEnabled,
    desktopPermissionCards,
    desktopPermissionMessage,
    geminiErrorMessage,
    geminiLaunching,
    geminiReady,
    handleCopyChromeExtensionDetailsUrl,
    handleCopyChromeExtensionsUrl,
    handleCopyChromeWebStoreUrl,
    handleDownloadEnterpriseBundle,
    handleSetSmartSummonsApprovalMode,
    handleSetAgentLearningEnabled,
    handleToggleDailyPersonalization,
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
    providerAuthError,
    providerAuthStatus,
    providerOptions,
    refreshDesktopPermissionsStatus,
    refreshChromeExtensionStatus,
    resetProviderAuthFlow,
    selectedProvider,
    selectedProviderRequiresCliAuth,
    toolApprovalMode,
    updateTaskMutation.isPending,
    agentLearningEnabled,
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
