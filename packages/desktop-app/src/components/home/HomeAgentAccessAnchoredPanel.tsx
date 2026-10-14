import { VmExecutionInfo } from '../terminal/VmExecutionInfo';
import { useTypedTranslation } from '@/i18n';

import { type RefObject, useCallback, useEffect, useMemo, useState } from 'react';

import { BrowserSecurityCard, DesktopAppSecurityCard } from '@aglit-ai/shared-ui';
import {
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
} from '@aglit-ai/types';
import { ExternalLink } from 'lucide-react';

import { p1_profileTools } from '../../generated/tool-client';
import { useToast } from '../../hooks/useToast';
import type { Agent } from '../../stores/agentStore';
import { usePageStore } from '../../stores/pageStore';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import {
  anchoredDialogFooterSectionClassName,
  anchoredDialogPrimaryButtonClassName,
  anchoredDialogSecondaryButtonClassName,
  anchoredDialogTopSectionClassName,
} from '../AnchoredDialog';
import { AnchoredMenu } from '../AnchoredMenu';

export type HomeAgentAccessPanelKey = 'websites' | 'folders' | 'terminal' | 'apps' | null;

interface BrowserProfile {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  settings?: {
    securitySettings?: {
      allowedOrigins?: string[];
    };
    networkAccessControls?: {
      allowAllByDefault?: boolean;
      allowedDomains?: string[];
      allowedURLPatterns?: string[];
    };
    metadata?: {
      managed?: boolean;
    };
    sessionOptions?: Record<string, unknown>;
  };
}

interface DesktopAppProfile {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  settings?: {
    securitySettings?: {
      allowedAppIds?: string[];
    };
    metadata?: {
      managed?: boolean;
    };
  };
}

interface HomeAgentAccessAnchoredPanelProps {
  agent: Agent;
  activePanel: HomeAgentAccessPanelKey;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

const DEFAULT_BROWSER_PROFILE_ID = 'browser-profile-no-sandbox';
const panelClassName =
  'border-slate-600/85 bg-[linear-gradient(180deg,rgba(15,23,42,0.9),rgba(2,6,23,0.95))] shadow-[0_28px_90px_-24px_rgba(0,0,0,0.92)] ring-1 ring-white/10 backdrop-blur-2xl';

const isManagedProfile = (
  profile: BrowserProfile | DesktopAppProfile | null | undefined
): boolean => {
  if (!profile) {
    return false;
  }
  const metadata =
    typeof profile.settings === 'object' && profile.settings
      ? (profile.settings as { metadata?: { managed?: boolean } }).metadata
      : undefined;
  const isDefaultProfile =
    'isDefault' in profile && typeof profile.isDefault === 'boolean' ? profile.isDefault : false;
  return isDefaultProfile || metadata?.managed === true;
};

const getBrowserAllowedOrigins = (profile: BrowserProfile | null): string[] => {
  if (!profile) {
    return [];
  }

  const directOrigins = profile.settings?.securitySettings?.allowedOrigins;
  if (Array.isArray(directOrigins) && directOrigins.length > 0) {
    return directOrigins.map(origin => origin.trim()).filter(Boolean);
  }

  const networkAccessControls = profile.settings?.networkAccessControls;
  if (!networkAccessControls) {
    return [];
  }

  const allowedDomains = Array.isArray(networkAccessControls.allowedDomains)
    ? networkAccessControls.allowedDomains
    : [];
  const allowedURLPatterns = Array.isArray(networkAccessControls.allowedURLPatterns)
    ? networkAccessControls.allowedURLPatterns
    : [];
  const domainOrigins =
    networkAccessControls.allowAllByDefault === false
      ? allowedDomains.flatMap(domain => [`http://${domain}:*`, `https://${domain}:*`])
      : [];

  return [...domainOrigins, ...allowedURLPatterns].map(origin => origin.trim()).filter(Boolean);
};

const getAllowedActionSet = (agent: Agent, toolId: string): Set<string> | null => {
  const enabledToolIds = Array.isArray(agent.toolIds) ? agent.toolIds : [];
  if (!enabledToolIds.includes(toolId)) {
    return null;
  }

  const context = (
    agent.toolIdToAgentSpecificToolContext as
      | Record<string, { allowedActions?: unknown } | undefined>
      | undefined
  )?.[toolId];
  const allowedActions = Array.isArray(context?.allowedActions)
    ? context.allowedActions
        .map(action => (typeof action === 'string' ? action.trim().toLowerCase() : ''))
        .filter(Boolean)
    : [];

  return allowedActions.length > 0 ? new Set(allowedActions) : null;
};

const hasToolActionAccess = (agent: Agent, toolId: string, actions: readonly string[]): boolean => {
  const enabledToolIds = Array.isArray(agent.toolIds) ? agent.toolIds : [];
  if (!enabledToolIds.includes(toolId)) {
    return false;
  }

  const allowedActions = getAllowedActionSet(agent, toolId);
  if (!allowedActions) {
    return true;
  }

  return actions.some(action => allowedActions.has(action.trim().toLowerCase()));
};

function CapabilitySection({
  title,
  items,
}: {
  title: string;
  items: Array<{ label: string; enabled: boolean }>;
}) {
  return (
    <div className="rounded-[24px] border border-slate-800/70 bg-slate-950/55 p-4">
      <div className="mb-3 text-xs font-semibold uppercase tracking-[0.08em] text-slate-400">
        {title}
      </div>
      <div className="flex flex-wrap gap-2">
        {items.map(item => (
          <span
            key={item.label}
            className={`inline-flex items-center rounded-full border px-3 py-1 text-[11px] font-medium ${
              item.enabled
                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                : 'border-slate-700/70 bg-slate-900/70 text-slate-400'
            }`}
          >
            {item.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function AccessNotice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-amber-400/20 bg-amber-400/10 px-4 py-3 text-sm text-amber-100/90">
      {children}
    </div>
  );
}

export function HomeAgentAccessAnchoredPanel({
  agent,
  activePanel,
  anchorRef,
  onClose,
}: HomeAgentAccessAnchoredPanelProps) {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);

  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>([]);
  const [desktopProfiles, setDesktopProfiles] = useState<DesktopAppProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [browserOrigins, setBrowserOrigins] = useState<string[]>([]);
  const [appIds, setAppIds] = useState<string[]>([]);

  const loadProfiles = useCallback(async () => {
    if (!activePanel) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [browserResult, desktopResult] = await Promise.all([
        p1_profileTools.profile(
          { profile: 'browser', action: 'list' as const },
          'Loading browser profiles for home agent access panel'
        ),
        p1_profileTools.profile(
          { profile: 'desktop', action: 'list' as const },
          'Loading desktop app profiles for home agent access panel'
        ),
      ]);

      setBrowserProfiles(
        browserResult.success
          ? (((browserResult.data as { profiles?: BrowserProfile[] } | undefined)?.profiles ??
              []) as BrowserProfile[])
          : []
      );
      setDesktopProfiles(
        desktopResult.success
          ? (((desktopResult.data as { profiles?: DesktopAppProfile[] } | undefined)?.profiles ??
              []) as DesktopAppProfile[])
          : []
      );
    } catch (loadError) {
      console.error('Failed to load access profiles:', loadError);
      setError(loadError instanceof Error ? loadError.message : 'Failed to load access profiles.');
    } finally {
      setLoading(false);
    }
  }, [activePanel]);

  useEffect(() => {
    if (!activePanel) {
      return;
    }
    void loadProfiles();
  }, [activePanel, loadProfiles]);

  const browserProfile = useMemo(() => {
    const preferredId =
      agent.securityConfig?.browserProfileId ||
      browserProfiles.find(profile => profile.id === DEFAULT_BROWSER_PROFILE_ID)?.id ||
      browserProfiles[0]?.id ||
      '';
    return browserProfiles.find(profile => profile.id === preferredId) ?? null;
  }, [agent.securityConfig?.browserProfileId, browserProfiles]);

  const desktopProfile = useMemo(() => {
    const preferredId =
      agent.securityConfig?.desktopAppProfileId ||
      desktopProfiles.find(
        profile => profile.id === DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
      )?.id ||
      desktopProfiles[0]?.id ||
      '';
    return desktopProfiles.find(profile => profile.id === preferredId) ?? null;
  }, [agent.securityConfig?.desktopAppProfileId, desktopProfiles]);

  useEffect(() => {
    setBrowserOrigins(getBrowserAllowedOrigins(browserProfile));
  }, [browserProfile]);

  useEffect(() => {
    setAppIds(desktopProfile?.settings?.securitySettings?.allowedAppIds ?? []);
  }, [desktopProfile]);


  const openProfileManager = useCallback(
    (kind: 'browser' | 'desktop', profileId: string | null | undefined) => {
      if (!profileId) {
        return;
      }
      requestProfileNavigation({ type: kind, profileId, createdAt: Date.now() });
      setCurrentView(kind === 'desktop' ? 'apps' : 'browser');
      onClose();
    },
    [onClose, requestProfileNavigation, setCurrentView]
  );

  const ensureAuth = useCallback(
    async (reason: string) => {
      if (!shouldRequireTouchId()) {
        return;
      }
      const auth = await requireTouchId(reason);
      if (!auth.success) {
        throw new Error(t('common.error.touchIdRequired'));
      }
    },
    [t]
  );

  const handleSaveWebsites = useCallback(async () => {
    if (!browserProfile || isManagedProfile(browserProfile)) {
      return;
    }
    setSaving(true);
    try {
      await ensureAuth('Save browser profile security');
      const allowedOrigins = browserOrigins.map(origin => origin.trim()).filter(Boolean);
      const result = await p1_profileTools.profile(
        {
          profile: 'browser',
          action: 'update',
          args: {
            profileId: browserProfile.id,
            securitySettings: {
              ...(browserProfile.settings?.securitySettings || {}),
              allowedOrigins,
            },
            settings: {
              ...(browserProfile.settings || {}),
              sessionOptions: {
                ...(browserProfile.settings?.sessionOptions || {}),
              },
            },
          },
        },
        'Updating browser profile origins from anchored access panel'
      );
      if (!result.success) {
        throw new Error(result.error || 'Failed to update browser profile');
      }
      toast.success('Website access updated.');
      await loadProfiles();
      onClose();
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update website access.'
      );
    } finally {
      setSaving(false);
    }
  }, [browserOrigins, browserProfile, ensureAuth, loadProfiles, onClose, toast]);

  const handleSaveApps = useCallback(async () => {
    if (!desktopProfile || isManagedProfile(desktopProfile)) {
      return;
    }
    setSaving(true);
    try {
      await ensureAuth('Save app profile access');
      const allowedAppIds = appIds.map(appId => appId.trim()).filter(Boolean);
      const result = await p1_profileTools.profile(
        {
          profile: 'desktop',
          action: 'update',
          args: {
            profileId: desktopProfile.id,
            settings: {
              ...(desktopProfile.settings || {}),
              securitySettings: {
                ...(desktopProfile.settings?.securitySettings || {}),
                allowedAppIds,
              },
            },
          },
        },
        'Updating desktop app access from anchored access panel'
      );
      if (!result.success) {
        throw new Error(result.error || 'Failed to update desktop app profile');
      }
      toast.success('App access updated.');
      await loadProfiles();
      onClose();
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : 'Failed to update app access.');
    } finally {
      setSaving(false);
    }
  }, [appIds, desktopProfile, ensureAuth, loadProfiles, onClose, toast]);

  const browserReadOnly = isManagedProfile(browserProfile);
  const appsReadOnly = isManagedProfile(desktopProfile);
  const browserSessionMode =
    browserProfile?.settings?.sessionOptions?.mode === 'ephemeral-sandbox' ||
    browserProfile?.settings?.sessionOptions?.mode === 'reusable-sandbox'
      ? browserProfile.settings.sessionOptions.mode
      : 'real';
  const browserActionCapabilities = useMemo(
    () => [
      {
        label: 'Read page',
        enabled: hasToolActionAccess(agent, 'p1_browser', ['view', 'query_dom']),
      },
      { label: 'Click', enabled: hasToolActionAccess(agent, 'p1_browser', ['click']) },
      { label: 'Type', enabled: hasToolActionAccess(agent, 'p1_browser', ['type_text']) },
      {
        label: 'Download',
        enabled: hasToolActionAccess(agent, 'p1_browser', [
          'download_file',
          'check_download_progress',
        ]),
      },
    ],
    [agent]
  );
  const browserRuntimeCapabilities = useMemo(
    () => [
      { label: "Use user's browser", enabled: browserSessionMode === 'real' },
      { label: 'Use ephemeral sandbox', enabled: browserSessionMode === 'ephemeral-sandbox' },
      { label: 'Use sandbox', enabled: browserSessionMode === 'reusable-sandbox' },
    ],
    [browserSessionMode]
  );
  const hasFileReadAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_file', ['view', 'open']),
    [agent]
  );
  const hasFileListAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_file', ['search']),
    [agent]
  );
  const hasFileWriteAccess = useMemo(
    () =>
      hasToolActionAccess(agent, 'p1_file', [
        'write',
        'update',
        'delete',
        'patch',
        'session_write',
        'revert',
      ]),
    [agent]
  );
  const hasTerminalTypeAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_terminal', ['type']),
    [agent]
  );
  const folderCapabilities = useMemo(
    () => [
      { label: 'Can read files', enabled: hasFileReadAccess },
      { label: 'Can list files', enabled: hasFileListAccess },
      { label: 'Can write files', enabled: hasFileWriteAccess },
    ],
    [hasFileListAccess, hasFileReadAccess, hasFileWriteAccess]
  );
  const terminalActionCapabilities = useMemo(
    () => [{ label: 'Type commands', enabled: hasTerminalTypeAccess }],
    [hasTerminalTypeAccess]
  );
  if (!activePanel) {
    return null;
  }

  const footerButtons = (
    <div className="flex items-center justify-end gap-2">
      {activePanel === 'websites' && browserProfile ? (
        <button
          type="button"
          className={anchoredDialogSecondaryButtonClassName}
          onClick={() => openProfileManager('browser', browserProfile.id)}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          Open profile
        </button>
      ) : null}
      {activePanel === 'apps' && desktopProfile ? (
        <button
          type="button"
          className={anchoredDialogSecondaryButtonClassName}
          onClick={() => openProfileManager('desktop', desktopProfile.id)}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          Open profile
        </button>
      ) : null}
      <button type="button" className={anchoredDialogSecondaryButtonClassName} onClick={onClose}>
        {t('common.action.cancel')}
      </button>
      {activePanel === 'websites' ? (
        <button
          type="button"
          className={anchoredDialogPrimaryButtonClassName}
          disabled={!browserProfile || browserReadOnly || saving}
          onClick={() => void handleSaveWebsites()}
        >
          Save
        </button>
      ) : null}
      {activePanel === 'apps' ? (
        <button
          type="button"
          className={anchoredDialogPrimaryButtonClassName}
          disabled={!desktopProfile || appsReadOnly || saving}
          onClick={() => void handleSaveApps()}
        >
          Save
        </button>
      ) : null}
    </div>
  );

  return (
    <AnchoredMenu
      isOpen={Boolean(activePanel)}
      onClose={onClose}
      anchorRef={anchorRef}
      side="bottom"
      align="end"
      offset={12}
      widthClassName={activePanel === 'folders' ? 'w-[720px]' : 'w-[560px]'}
      className={panelClassName}
      bodyClassName="px-4 py-4"
    >
      {activePanel === 'websites' ? (
        <div className="space-y-4">
          <div className={anchoredDialogTopSectionClassName + ' -mx-4 -mt-4 px-4 py-4 mb-4'}>
            <div className="pr-10 text-lg font-semibold text-white">Websites</div>
            <div className="mt-1 text-xs leading-5 text-slate-300">
              Review and edit the websites this agent can access through its browser profile.
            </div>
          </div>
          {loading ? (
            <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-sm text-slate-300">
              Loading website access...
            </div>
          ) : error ? (
            <AccessNotice>{error}</AccessNotice>
          ) : !browserProfile ? (
            <AccessNotice>No browser profile is assigned to this agent.</AccessNotice>
          ) : (
            <>
              {browserReadOnly ? (
                <AccessNotice>
                  This browser profile is managed or default. Open the Browser page for advanced
                  edits.
                </AccessNotice>
              ) : null}
              <CapabilitySection title="Browser actions" items={browserActionCapabilities} />
              <CapabilitySection title="Browser environment" items={browserRuntimeCapabilities} />
              <BrowserSecurityCard
                name={browserProfile.name}
                description={browserProfile.description}
                allowedOrigins={browserOrigins}
                onOriginsChange={browserReadOnly ? undefined : setBrowserOrigins}
                disabled={browserReadOnly || saving}
                variant="settings"
                showProfileTypePrefix={false}
                addButtonLabel="Add website"
              />
            </>
          )}
          <div className={`${anchoredDialogFooterSectionClassName} -mx-4 -mb-4 mt-4 px-4 py-3`}>
            {footerButtons}
          </div>
        </div>
      ) : null}

      {activePanel === 'folders' || activePanel === 'terminal' ? (
        <div className="space-y-4">
          <VmExecutionInfo />
          {activePanel === 'folders' ? <CapabilitySection title="File actions" items={folderCapabilities} /> : <CapabilitySection title="Terminal actions" items={terminalActionCapabilities} />}
          <div className={`${anchoredDialogFooterSectionClassName} -mx-4 -mb-4 mt-4 px-4 py-3`}>{footerButtons}</div>
        </div>
      ) : null}

      {activePanel === 'apps' ? (
        <div className="space-y-4">
          <div className={anchoredDialogTopSectionClassName + ' -mx-4 -mt-4 px-4 py-4 mb-4'}>
            <div className="pr-10 text-lg font-semibold text-white">Apps</div>
            <div className="mt-1 text-xs leading-5 text-slate-300">
              Review and edit the desktop apps this agent can control.
            </div>
          </div>
          {loading ? (
            <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-sm text-slate-300">
              Loading app access...
            </div>
          ) : error ? (
            <AccessNotice>{error}</AccessNotice>
          ) : !desktopProfile ? (
            <AccessNotice>No desktop app profile is assigned to this agent.</AccessNotice>
          ) : (
            <>
              {appsReadOnly ? (
                <AccessNotice>
                  This app profile is managed or default. Open the Apps page for advanced edits.
                </AccessNotice>
              ) : null}
              <DesktopAppSecurityCard
                name={desktopProfile.name}
                description={desktopProfile.description}
                allowedAppIds={appIds}
                onAppIdsChange={appsReadOnly ? undefined : setAppIds}
                disabled={appsReadOnly || saving}
                variant="settings"
                showProfileTypePrefix={false}
              />
            </>
          )}
          <div className={`${anchoredDialogFooterSectionClassName} -mx-4 -mb-4 mt-4 px-4 py-3`}>
            {footerButtons}
          </div>
        </div>
      ) : null}
    </AnchoredMenu>
  );
}
