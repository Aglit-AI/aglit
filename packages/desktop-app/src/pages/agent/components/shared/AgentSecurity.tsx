import React, { useEffect, useState } from 'react';

import {
  AgentSecurityConfig,
  TerminalProfile as ContainerProfile,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
} from '@aglit-ai/types';
import { Chrome, Earth as Globe, Monitor, Terminal } from 'lucide-react';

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

// App ID display names and icons for well-known IDs
const APP_ID_DISPLAY: Record<string, { name: string; icon: React.ReactNode }> = {
  browser: { name: 'Sandboxed Browser', icon: <Chrome className="h-3.5 w-3.5 text-blue-400" /> },
  desktop: { name: 'Desktop Surface', icon: <Monitor className="h-3.5 w-3.5 text-indigo-400" /> },
  '*': { name: 'All Applications', icon: null },
};

/**
 * Get display info for an app ID
 */
function getAppDisplay(appId: string): { name: string; icon: React.ReactNode | null } {
  const display = APP_ID_DISPLAY[appId.toLowerCase()];
  if (display) {
    return display;
  }
  return { name: appId, icon: null };
}

interface DesktopAppProfile {
  id: string;
  name: string;
  description?: string;
  settings?: {
    securitySettings?: {
      allowedAppIds?: string[];
    };
  };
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
  const [desktopAppProfiles, setDesktopAppProfiles] = useState<DesktopAppProfile[]>([]);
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

      try {
        const desktopProfileResponse = await api.call<{ profiles: DesktopAppProfile[] }>({
          method: 'GET',
          path: '/desktop-app-profiles/',
        });
        setDesktopAppProfiles(desktopProfileResponse.profiles || []);
      } catch (desktopProfileError) {
        console.warn('Desktop app profiles not available:', desktopProfileError);
        setDesktopAppProfiles([]);
      }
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

  const handleDesktopAppProfileChange = (profileId: string) => {
    const updatedConfig = {
      ...(effectiveSecurityConfig || {}),
      desktopAppProfileId: profileId || undefined,
    };
    onSecurityConfigChange(updatedConfig);
  };

  const resolvedDesktopAppProfileId =
    effectiveSecurityConfig?.desktopAppProfileId ||
    desktopAppProfiles.find(
      profile => profile.id === DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
    )?.id ||
    desktopAppProfiles[0]?.id ||
    DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP;

  const selectedDesktopAppProfile =
    desktopAppProfiles.find(profile => profile.id === resolvedDesktopAppProfileId) || null;

  const selectedAllowedAppIds =
    selectedDesktopAppProfile?.settings?.securitySettings?.allowedAppIds || [];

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
          <Monitor className="w-4 h-4 text-indigo-400" />
          <h3 className="text-sm font-semibold text-slate-100">Desktop & App Access</h3>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          Choose which desktop/app profile this agent uses. Profiles control the bundle IDs the
          computer agent can automate. Include <code className="text-slate-200">desktop</code> in a
          profile to allow clicks on the raw desktop surface (outside of app windows).
        </p>

        <select
          value={desktopAppProfiles.length > 0 ? resolvedDesktopAppProfileId : ''}
          onChange={event => handleDesktopAppProfileChange(event.target.value)}
          className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none disabled:opacity-60"
          disabled={disabled || desktopAppProfiles.length === 0}
        >
          {desktopAppProfiles.map(profile => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
              {profile.description ? ` • ${profile.description}` : ''}
            </option>
          ))}
        </select>
        {desktopAppProfiles.length === 0 && (
          <p className="text-xs text-slate-500 mt-2">
            No desktop/app profiles available yet. Agents will fall back to the default &ldquo;All
            Apps & Desktop Access&rdquo; profile.
          </p>
        )}

        {selectedDesktopAppProfile && (
          <div className="mt-4 rounded-xl border border-slate-800/80 bg-slate-900/40 p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Allowed bundle IDs
              </span>
              <span className="text-[11px] text-slate-400">
                {selectedAllowedAppIds.length === 0
                  ? 'None'
                  : `${selectedAllowedAppIds.length} item(s)`}
              </span>
            </div>
            {selectedAllowedAppIds.length === 0 ? (
              <p className="text-xs text-red-300">
                This profile does not allow any apps. Add at least one bundle ID (or `*`) to use it.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {selectedAllowedAppIds.slice(0, 10).map(appId => {
                  const { name, icon } = getAppDisplay(appId);
                  return (
                    <span
                      key={appId}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800/60 px-2 py-1 text-[11px] text-slate-100"
                    >
                      {icon}
                      <span className={icon ? '' : 'font-mono'}>{name}</span>
                    </span>
                  );
                })}
                {selectedAllowedAppIds.length > 10 && (
                  <span className="text-[11px] text-slate-400">
                    +{selectedAllowedAppIds.length - 10} more
                  </span>
                )}
              </div>
            )}
            <p className="mt-3 text-[11px] text-slate-500">
              Use <code className="text-slate-200">*</code> to allow every app or{' '}
              <code className="text-slate-200">desktop</code> to enable raw desktop clicks.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
