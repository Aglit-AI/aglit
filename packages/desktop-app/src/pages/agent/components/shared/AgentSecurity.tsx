import { useEffect, useState } from 'react';

import { AgentSecurityConfig, TerminalProfile as ContainerProfile } from '@aglit-ai/types';
import { Earth as Globe, Monitor, RefreshCw, Terminal, X } from 'lucide-react';

import { GradientButton } from '../../../../components/GradientButton';
import api from '../../../../hooks/api';
import { Agent } from '../../../../stores/agentStore';

// Note: BrowserProfile is defined in the backend service for now
interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  lastUsed?: string;
  isActive: boolean;
  settings?: any;
}

interface AgentSecurityProps {
  agent: Agent;
  onSecurityConfigChange: (securityConfig: AgentSecurityConfig) => void;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  disabled?: boolean;
  securityConfigOverride?: AgentSecurityConfig | null;
}

const DEFAULT_BROWSER_PROFILE_ID = 'browser-profile-no-sandbox';

interface RunningApplication {
  name: string;
  bundleId: string;
  frontmost?: boolean;
  icon?: string | null;
}

export function AgentSecurity({
  agent,
  onSecurityConfigChange,
  onSave: _onSave,
  onRevert: _onRevert,
  saveStatus: _saveStatus,
  disabled = false,
  securityConfigOverride,
}: AgentSecurityProps) {
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>([]);
  const [containerProfiles, setContainerProfiles] = useState<ContainerProfile[]>([]);
  const [applications, setApplications] = useState<RunningApplication[]>([]);
  const [appsRefreshing, setAppsRefreshing] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appIdInput, setAppIdInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Guard clause for undefined agent
  if (!agent) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-center py-16">
          <div className="text-sm text-slate-400">No agent selected</div>
        </div>
      </div>
    );
  }

  const effectiveSecurityConfig = securityConfigOverride ?? agent.securityConfig ?? undefined;

  const fetchApplications = async ({ silent = false }: { silent?: boolean } = {}) => {
    if (!silent) {
      setAppsRefreshing(true);
    }
    setAppsError(null);

    try {
      const response = await api.call<{ applications: RunningApplication[] }>({
        method: 'GET',
        path: '/desktop-sessions/running-applications',
      });
      setApplications(response.applications || []);
    } catch (appsFetchError) {
      console.warn('Running applications not available:', appsFetchError);
      setApplications([]);
      setAppsError('Failed to load running applications');
    } finally {
      if (!silent) {
        setAppsRefreshing(false);
      }
    }
  };

  const loadProfiles = async () => {
    try {
      setLoading(true);
      setError(null);

      // Load browser profiles
      try {
        const browserResponse = await api.call<{ profiles: any[] }>({
          method: 'GET',
          path: '/browser-profiles/',
        });
        setBrowserProfiles(browserResponse.profiles || []);
      } catch (browserError) {
        console.warn('Browser profiles not available:', browserError);
        setBrowserProfiles([]);
      }

      // Load container profiles
      try {
        const containerResponse = await api.call<{ profiles: any[] }>({
          method: 'GET',
          path: '/terminals/profiles',
        });
        setContainerProfiles(containerResponse.profiles || []);
      } catch (containerError: any) {
        // Silently handle 404 - container profiles feature not implemented yet
        if (containerError?.message?.includes('404') || containerError?.status === 404) {
          setContainerProfiles([]);
        } else {
          console.warn('Container profiles not available:', containerError);
          setContainerProfiles([]);
        }
      }

      await fetchApplications({ silent: true });
    } catch (err) {
      console.error('Failed to load profiles:', err);
      setError('Failed to load profile data');
    } finally {
      setLoading(false);
    }
  };

  // Load profiles on component mount
  useEffect(() => {
    loadProfiles();
  }, []);

  const handleBrowserProfileChange = (profileId: string) => {
    const updatedConfig = {
      ...(effectiveSecurityConfig || {}),
      browserProfileId: profileId || undefined,
    };
    onSecurityConfigChange(updatedConfig);
  };

  const handleContainerProfileChange = (profileId: string) => {
    const updatedConfig = {
      ...(effectiveSecurityConfig || {}),
      terminalProfileId: profileId || undefined,
    };
    onSecurityConfigChange(updatedConfig);
  };

  const allowedAppIds = Array.isArray(
    effectiveSecurityConfig?.desktopAndAppsSecurity?.allowedAppIds
  )
    ? (effectiveSecurityConfig?.desktopAndAppsSecurity?.allowedAppIds as string[])
    : [];
  const allowedAppIdSet = new Set(allowedAppIds.map(id => id.toLowerCase()));

  const updateAllowedAppIds = (next: string[]) => {
    const sanitized = next
      .map(id => id.trim())
      .filter(id => id.length > 0);

    const deduped: string[] = [];
    const seen = new Set<string>();
    sanitized.forEach(id => {
      const key = id.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      deduped.push(id);
    });

    const nextConfig: AgentSecurityConfig = {
      ...(effectiveSecurityConfig || {}),
    };

    if (deduped.length === 0) {
      if (nextConfig.desktopAndAppsSecurity) {
        const { ...rest } = nextConfig.desktopAndAppsSecurity;
        delete rest.allowedAppIds;
        if (Object.keys(rest).length === 0) {
          delete nextConfig.desktopAndAppsSecurity;
        } else {
          nextConfig.desktopAndAppsSecurity = rest;
        }
      }
      onSecurityConfigChange(nextConfig);
      return;
    }

    nextConfig.desktopAndAppsSecurity = {
      ...(nextConfig.desktopAndAppsSecurity || {}),
      allowedAppIds: deduped,
    };
    onSecurityConfigChange(nextConfig);
  };

  const handleAddAppId = (value?: string) => {
    if (disabled) return;
    const candidate = (value ?? appIdInput).trim();
    if (!candidate) {
      if (!value) {
        setAppIdInput('');
      }
      return;
    }
    const normalized = candidate.toLowerCase();
    const alreadyExists = allowedAppIdSet.has(normalized);
    if (alreadyExists) {
      if (!value) {
        setAppIdInput('');
      }
      return;
    }
    updateAllowedAppIds([...allowedAppIds, candidate]);
    if (!value) {
      setAppIdInput('');
    }
  };

  const handleRemoveAppId = (appId: string) => {
    if (disabled) return;
    updateAllowedAppIds(allowedAppIds.filter(id => id !== appId));
  };

  if (loading) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-center py-16">
          <div className="text-sm text-slate-400">Loading security profiles...</div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-center py-16">
          <div className="text-center max-w-md">
            <div className="text-sm font-medium text-red-400 mb-2">Error loading profiles</div>
            <div className="text-xs text-slate-400 mb-4">{error}</div>
            <GradientButton onClick={loadProfiles} variant="primary-light" size="sm">
              Retry
            </GradientButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Browser Profile Section */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <Globe className="w-4 h-4 text-blue-500" />
          <h3 className="text-sm font-semibold text-slate-100">Browser Profile</h3>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          Select which browser profile to use for web automation tasks
        </p>
        <select
          value={
            effectiveSecurityConfig?.browserProfileId ??
            browserProfiles.find(profile => profile.id === DEFAULT_BROWSER_PROFILE_ID)?.id ??
            browserProfiles[0]?.id ??
            ''
          }
          onChange={e => handleBrowserProfileChange(e.target.value)}
          className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none disabled:opacity-60"
          disabled={disabled || browserProfiles.length === 0}
        >
          {browserProfiles.map(profile => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
              {profile.description ? ` • ${profile.description}` : ''}
            </option>
          ))}
        </select>
        {browserProfiles.length === 0 && (
          <p className="text-xs text-slate-500 mt-2">
            No browser profiles available. Create one in the Browser page.
          </p>
        )}
      </div>

      {/* Container Profile Section */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <Terminal className="w-4 h-4 text-green-500" />
          <h3 className="text-sm font-semibold text-slate-100">Container Profile</h3>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          Select which containerized profile to use for command execution
        </p>
        <select
          value={
            effectiveSecurityConfig?.terminalProfileId ??
            containerProfiles.find(profile => profile.id === 'terminal-profile-no-sandbox')?.id ??
            containerProfiles[0]?.id ??
            ''
          }
          onChange={e => handleContainerProfileChange(e.target.value)}
          className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none disabled:opacity-60"
          disabled={disabled || containerProfiles.length === 0}
        >
          {containerProfiles.map(profile => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
              {profile.description ? ` • ${profile.description}` : ''}
            </option>
          ))}
        </select>
        {containerProfiles.length === 0 && (
          <p className="text-xs text-slate-500 mt-2">
            No container profiles available. Create one in the Container page.
          </p>
        )}
      </div>

      {/* Desktop & App Access Section */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <Monitor className="w-4 h-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-slate-100">Desktop & App Access</h3>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          Control which macOS apps this agent can interact with by bundle ID (e.g. com.apple.Mail).
          Use <code className="text-slate-200">*</code> to allow every app. Adding{' '}
          <code className="text-slate-200">desktop</code> explicitly allows clicks on the bare
          desktop background instead of an app window.
        </p>

        <div className="space-y-3">
          <div className="min-h-[44px] rounded-xl border border-slate-700/60 bg-slate-950/40 px-3 py-2">
            {allowedAppIds.length === 0 ? (
              <p className="text-xs text-slate-500">
                No app restrictions — the agent can request any running application.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {allowedAppIds.map(appId => (
                  <span
                    key={appId}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-800/70 px-2 py-1 text-xs text-slate-100"
                  >
                    {appId}
                    <button
                      type="button"
                      onClick={() => handleRemoveAppId(appId)}
                      className="text-slate-400 hover:text-slate-100 disabled:opacity-40"
                      disabled={disabled}
                      aria-label={`Remove ${appId}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              placeholder="e.g. com.apple.mail, desktop, *"
              value={appIdInput}
              onChange={event => setAppIdInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAddAppId();
                }
              }}
              disabled={disabled}
              className="flex-1 rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none disabled:opacity-60"
            />
            <button
              type="button"
              onClick={() => handleAddAppId()}
              disabled={disabled || appIdInput.trim().length === 0}
              className="rounded-xl border border-sky-500/60 bg-sky-500/10 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:bg-sky-500/20 disabled:opacity-50"
            >
              Add
            </button>
          </div>

          <p className="text-[11px] text-slate-500">
            <code className="text-slate-300">*</code> lets the agent drive any app.{' '}
            <code className="text-slate-300">desktop</code> enables raw desktop clicks (outside app
            windows) for surface-level automation.
          </p>

          <div className="rounded-xl border border-slate-800/80 bg-slate-900/40 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Running applications
              </span>
              <button
                type="button"
                onClick={() => fetchApplications()}
                disabled={disabled || appsRefreshing}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/70 px-3 py-1 text-[11px] font-medium text-slate-200 transition hover:border-sky-400 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${appsRefreshing ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {appsError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] text-red-200">
                {appsError}
              </div>
            )}

            {applications.length === 0 ? (
              <p className="text-xs text-slate-500">
                Launch an app to see it here for quick access, or enter a bundle ID manually.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {applications.slice(0, 12).map((app, index) => {
                  const bundleId = (app.bundleId ?? '').trim();
                  const isAllowed =
                    bundleId.length > 0 && allowedAppIdSet.has(bundleId.toLowerCase());
                  return (
                    <button
                      key={bundleId || `${app.name}-${index}`}
                      type="button"
                      onClick={() => bundleId && handleAddAppId(bundleId)}
                      disabled={disabled || !bundleId || Boolean(isAllowed)}
                      className={`flex min-w-[180px] flex-1 items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${
                        isAllowed
                          ? 'border-sky-500/60 bg-sky-500/10 text-sky-100'
                          : 'border-slate-700/60 bg-slate-800/40 text-slate-200 hover:border-sky-400'
                      } ${disabled || !bundleId ? 'opacity-60 cursor-not-allowed' : ''}`}
                    >
                      {app.icon ? (
                        <img src={app.icon} alt="" className="h-6 w-6 rounded-lg object-cover" />
                      ) : (
                        <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-slate-700 text-[10px] font-semibold uppercase text-slate-200">
                          {(app.name || bundleId || '?').slice(0, 2)}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="truncate text-xs font-semibold text-slate-100">
                          {app.name || bundleId || 'Application'}
                        </div>
                        <div className="truncate text-[10px] text-slate-400">{bundleId}</div>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        {app.frontmost && (
                          <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-sky-200">
                            Active
                          </span>
                        )}
                        {isAllowed && (
                          <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-sky-200">
                            Added
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
