import { useTypedTranslation } from '@/i18n';

import { type RefObject, useCallback, useEffect, useMemo, useState } from 'react';

import { BrowserSecurityCard, DesktopAppSecurityCard, StringListEditor } from '@aglit-ai/shared-ui';
import {
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  type TerminalProfile,
  type TerminalSecuritySettings,
} from '@aglit-ai/types';
import { ExternalLink, FolderOpen, SquareTerminal } from 'lucide-react';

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
  profile: BrowserProfile | DesktopAppProfile | TerminalProfile | null | undefined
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

const getTerminalSecurity = (profile: TerminalProfile | null): TerminalSecuritySettings | null => {
  if (!profile?.settings) {
    return null;
  }
  const settings = profile.settings as {
    securitySettings?: TerminalSecuritySettings;
    sandbox?: TerminalSecuritySettings;
  };
  return settings.securitySettings ?? settings.sandbox ?? null;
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
  const [terminalProfiles, setTerminalProfiles] = useState<TerminalProfile[]>([]);
  const [desktopProfiles, setDesktopProfiles] = useState<DesktopAppProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [browserOrigins, setBrowserOrigins] = useState<string[]>([]);
  const [appIds, setAppIds] = useState<string[]>([]);
  const [readDirectories, setReadDirectories] = useState<string[]>([]);
  const [writeDirectories, setWriteDirectories] = useState<string[]>([]);

  const loadProfiles = useCallback(async () => {
    if (!activePanel) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [browserResult, terminalResult, desktopResult] = await Promise.all([
        p1_profileTools.profile(
          { profile: 'browser', action: 'list' as const },
          'Loading browser profiles for home agent access panel'
        ),
        p1_profileTools.profile(
          { profile: 'terminal', action: 'list' as const },
          'Loading terminal profiles for home agent access panel'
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
      setTerminalProfiles(
        terminalResult.success
          ? (((terminalResult.data as { profiles?: TerminalProfile[] } | undefined)?.profiles ??
              []) as TerminalProfile[])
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

  const terminalProfile = useMemo(() => {
    const preferredId = agent.securityConfig?.terminalProfileId?.trim();
    if (!preferredId) {
      return null;
    }
    return terminalProfiles.find(profile => profile.id === preferredId) ?? null;
  }, [agent.securityConfig?.terminalProfileId, terminalProfiles]);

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

  useEffect(() => {
    const security = getTerminalSecurity(terminalProfile);
    setReadDirectories(security?.allowedReadDirectories ?? []);
    setWriteDirectories(security?.allowedWriteDirectories ?? []);
  }, [terminalProfile]);

  const openProfileManager = useCallback(
    (kind: 'browser' | 'container' | 'desktop', profileId: string | null | undefined) => {
      if (!profileId) {
        return;
      }
      requestProfileNavigation({ type: kind, profileId, createdAt: Date.now() });
      setCurrentView(kind === 'desktop' ? 'apps' : kind === 'browser' ? 'browser' : 'container');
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

  const handleSaveFolders = useCallback(async () => {
    if (!terminalProfile || isManagedProfile(terminalProfile)) {
      return;
    }
    setSaving(true);
    try {
      await ensureAuth('Save terminal profile security');
      const currentSecurity = getTerminalSecurity(terminalProfile) ?? {};
      const sanitizedReadDirectories = readDirectories.map(entry => entry.trim()).filter(Boolean);
      const sanitizedWriteDirectories = writeDirectories.map(entry => entry.trim()).filter(Boolean);
      const mergedReadDirectories = Array.from(
        new Set([...sanitizedReadDirectories, ...sanitizedWriteDirectories])
      );
      const result = await p1_profileTools.profile(
        {
          profile: 'terminal',
          action: 'update' as const,
          args: {
            profileId: terminalProfile.id,
            securitySettings: {
              ...currentSecurity,
              allowedReadDirectories: mergedReadDirectories,
              allowedWriteDirectories: sanitizedWriteDirectories,
            },
          },
        },
        'Updating terminal profile directories from anchored access panel'
      );
      if (!result.success) {
        throw new Error(result.error || 'Failed to update terminal profile');
      }
      toast.success('Folder access updated.');
      await loadProfiles();
      onClose();
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update folder access.'
      );
    } finally {
      setSaving(false);
    }
  }, [
    ensureAuth,
    loadProfiles,
    onClose,
    readDirectories,
    terminalProfile,
    toast,
    writeDirectories,
  ]);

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
  const terminalReadOnly = isManagedProfile(terminalProfile);
  const appsReadOnly = isManagedProfile(desktopProfile);
  const hasFileTool = useMemo(
    () => Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_file'),
    [agent.toolIds]
  );
  const hasTerminalTool = useMemo(
    () => Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_terminal'),
    [agent.toolIds]
  );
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
  const terminalSecurity = useMemo(() => getTerminalSecurity(terminalProfile), [terminalProfile]);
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
  const hasAnyFileAccess = hasFileReadAccess || hasFileListAccess || hasFileWriteAccess;
  const hasTerminalQueryAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_terminal', ['query']),
    [agent]
  );
  const hasTerminalTypeAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_terminal', ['type']),
    [agent]
  );
  const canReadFolders = hasAnyFileAccess;
  const canWriteFolders = hasFileWriteAccess;
  const visibleReadDirectories = useMemo(
    () => (canReadFolders ? readDirectories : []),
    [canReadFolders, readDirectories]
  );
  const visibleWriteDirectories = useMemo(
    () => (canWriteFolders ? writeDirectories : []),
    [canWriteFolders, writeDirectories]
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
    () => [
      { label: 'Query terminal', enabled: hasTerminalQueryAccess },
      { label: 'Type commands', enabled: hasTerminalTypeAccess },
    ],
    [hasTerminalQueryAccess, hasTerminalTypeAccess]
  );
  const terminalRuntimeCapabilities = useMemo(
    () => [
      {
        label: 'Use real terminal',
        enabled: hasTerminalTool && terminalSecurity?.executionMode !== 'container',
      },
      {
        label: 'Use container',
        enabled: hasTerminalTool && terminalSecurity?.executionMode === 'container',
      },
    ],
    [hasTerminalTool, terminalSecurity?.executionMode]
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
      {activePanel === 'folders' && terminalProfile ? (
        <button
          type="button"
          className={anchoredDialogSecondaryButtonClassName}
          onClick={() => openProfileManager('container', terminalProfile.id)}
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
      {activePanel === 'terminal' && terminalProfile ? (
        <button
          type="button"
          className={anchoredDialogSecondaryButtonClassName}
          onClick={() => openProfileManager('container', terminalProfile.id)}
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
      {activePanel === 'folders' ? (
        <button
          type="button"
          className={anchoredDialogPrimaryButtonClassName}
          disabled={!terminalProfile || terminalReadOnly || saving || !hasAnyFileAccess}
          onClick={() => void handleSaveFolders()}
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

      {activePanel === 'folders' ? (
        <div className="space-y-4">
          <div className={anchoredDialogTopSectionClassName + ' -mx-4 -mt-4 px-4 py-4 mb-4'}>
            <div className="pr-10 text-lg font-semibold text-white">Folders</div>
            <div className="mt-1 text-xs leading-5 text-slate-300">
              Review and edit the folders this agent can access.
            </div>
          </div>
          {loading ? (
            <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-sm text-slate-300">
              Loading folder access...
            </div>
          ) : error ? (
            <AccessNotice>{error}</AccessNotice>
          ) : (
            <>
              {!hasFileTool ? (
                <AccessNotice>This agent does not have file access.</AccessNotice>
              ) : null}
              {terminalReadOnly ? (
                <AccessNotice>
                  This terminal profile is managed or default. Open the Containers page for advanced
                  edits.
                </AccessNotice>
              ) : null}
              {hasFileTool && !terminalProfile ? (
                <AccessNotice>
                  No terminal/container profile is assigned, so folder scope is currently empty.
                </AccessNotice>
              ) : null}
              <div className="rounded-[24px] border border-slate-800/70 bg-slate-950/55 p-5">
                <div className="mb-4 flex items-center gap-3">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-700/70 bg-slate-900/80 text-sky-200">
                    <FolderOpen className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {terminalProfile?.name ?? 'Folder scope'}
                    </div>
                    <div className="text-xs text-slate-400">
                      Read access: {visibleReadDirectories.length} • Write access:{' '}
                      {visibleWriteDirectories.length > 0 ? visibleWriteDirectories.length : ''}
                    </div>
                  </div>
                </div>
                <CapabilitySection title="Folder permissions" items={folderCapabilities} />
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <StringListEditor
                    label="Read access"
                    values={visibleReadDirectories}
                    onChange={terminalReadOnly || !canReadFolders ? undefined : setReadDirectories}
                    placeholder="${session}"
                    addPlaceholder="/path/to/directory"
                    addButtonLabel="Add directory"
                    helpText="Files and folders inside these directories can be read or listed."
                    disabled={terminalReadOnly || saving || !canReadFolders || !terminalProfile}
                    variant="settings"
                    pageSize={10}
                  />
                  <StringListEditor
                    label="Write access"
                    values={visibleWriteDirectories}
                    onChange={
                      terminalReadOnly || !canWriteFolders ? undefined : setWriteDirectories
                    }
                    placeholder="${session}"
                    addPlaceholder="/path/to/directory"
                    addButtonLabel="Add directory"
                    helpText="Files and folders inside these directories can be modified."
                    disabled={terminalReadOnly || saving || !canWriteFolders || !terminalProfile}
                    variant="settings"
                    tagColor="yellow"
                    pageSize={10}
                  />
                </div>
              </div>
            </>
          )}
          <div className={`${anchoredDialogFooterSectionClassName} -mx-4 -mb-4 mt-4 px-4 py-3`}>
            {footerButtons}
          </div>
        </div>
      ) : null}

      {activePanel === 'terminal' ? (
        <div className="space-y-4">
          <div className={anchoredDialogTopSectionClassName + ' -mx-4 -mt-4 px-4 py-4 mb-4'}>
            <div className="pr-10 text-lg font-semibold text-white">Terminal</div>
            <div className="mt-1 text-xs leading-5 text-slate-300">
              Review how this agent can use the terminal environment.
            </div>
          </div>
          {loading ? (
            <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-sm text-slate-300">
              Loading terminal access...
            </div>
          ) : error ? (
            <AccessNotice>{error}</AccessNotice>
          ) : !hasTerminalTool ? (
            <AccessNotice>This agent does not have terminal access.</AccessNotice>
          ) : !terminalProfile ? (
            <AccessNotice>No terminal profile is assigned to this agent.</AccessNotice>
          ) : (
            <>
              {terminalReadOnly ? (
                <AccessNotice>
                  This terminal profile is managed or default. Open the Containers page for advanced
                  edits.
                </AccessNotice>
              ) : null}
              <div className="rounded-[24px] border border-slate-800/70 bg-slate-950/55 p-5">
                <div className="mb-4 flex items-center gap-3">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-700/70 bg-slate-900/80 text-sky-200">
                    <SquareTerminal className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-white">{terminalProfile.name}</div>
                    <div className="text-xs text-slate-400">
                      Review terminal actions and runtime environment.
                    </div>
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <CapabilitySection title="Terminal actions" items={terminalActionCapabilities} />
                  <CapabilitySection
                    title="Terminal environment"
                    items={terminalRuntimeCapabilities}
                  />
                </div>
              </div>
            </>
          )}
          <div className={`${anchoredDialogFooterSectionClassName} -mx-4 -mb-4 mt-4 px-4 py-3`}>
            {footerButtons}
          </div>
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
