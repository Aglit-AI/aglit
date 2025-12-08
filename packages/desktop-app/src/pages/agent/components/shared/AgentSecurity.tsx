import { useEffect, useState } from 'react';

import {
  AgentSecurityConfig,
  TerminalProfile,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
} from '@aglit-ai/types';
import {
  BrowserSecurityCard,
  TerminalSecurityCard,
  DesktopAppSecurityCard,
} from '@aglit-ai/shared-ui';
import { Earth as Globe, Monitor, Terminal } from 'lucide-react';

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
  const [terminalProfiles, setTerminalProfiles] = useState<TerminalProfile[]>([]);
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

      // Load terminal profiles
      try {
        const terminalResponse = await api.call<{ profiles: any[] }>({
          method: 'GET',
          path: '/terminals/profiles',
        });
        setTerminalProfiles(terminalResponse.profiles || []);
      } catch (terminalError: any) {
        // Silently handle 404 - terminal profiles feature not implemented yet
        if (terminalError?.message?.includes('404') || terminalError?.status === 404) {
          setTerminalProfiles([]);
        } else {
          console.warn('Terminal profiles not available:', terminalError);
          setTerminalProfiles([]);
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

  const handleTerminalProfileChange = (profileId: string) => {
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

  // Resolve selected browser profile
  const resolvedBrowserProfileId =
    effectiveSecurityConfig?.browserProfileId ||
    browserProfiles.find(profile => profile.id === DEFAULT_BROWSER_PROFILE_ID)?.id ||
    browserProfiles[0]?.id ||
    '';

  const selectedBrowserProfile =
    browserProfiles.find(profile => profile.id === resolvedBrowserProfileId) || null;

  // Resolve selected terminal profile
  const resolvedTerminalProfileId =
    effectiveSecurityConfig?.terminalProfileId ||
    terminalProfiles.find(profile => profile.id === 'terminal-profile-no-sandbox')?.id ||
    terminalProfiles[0]?.id ||
    '';

  const selectedTerminalProfile =
    terminalProfiles.find(profile => profile.id === resolvedTerminalProfileId) || null;

  // Resolve selected desktop app profile
  const resolvedDesktopAppProfileId =
    effectiveSecurityConfig?.desktopAppProfileId ||
    desktopAppProfiles.find(
      profile => profile.id === DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
    )?.id ||
    desktopAppProfiles[0]?.id ||
    DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP;

  const selectedDesktopAppProfile =
    desktopAppProfiles.find(profile => profile.id === resolvedDesktopAppProfileId) || null;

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
          value={resolvedBrowserProfileId}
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
        {selectedBrowserProfile && (
          <div className="mt-3">
            <BrowserSecurityCard
              name={selectedBrowserProfile.name}
              description={selectedBrowserProfile.description}
              allowedOrigins={selectedBrowserProfile.settings?.securitySettings?.allowedOrigins}
              variant="preview"
              showProfileTypePrefix={false}
            />
          </div>
        )}
      </div>

      {/* Terminal Profile Section */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <Terminal className="w-4 h-4 text-green-500" />
          <h3 className="text-sm font-semibold text-slate-100">Terminal Profile</h3>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          Select which terminal profile to use for command execution
        </p>
        <select
          value={resolvedTerminalProfileId}
          onChange={e => handleTerminalProfileChange(e.target.value)}
          className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none disabled:opacity-60"
          disabled={disabled || terminalProfiles.length === 0}
        >
          {terminalProfiles.map(profile => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
              {profile.description ? ` • ${profile.description}` : ''}
            </option>
          ))}
        </select>
        {terminalProfiles.length === 0 && (
          <p className="text-xs text-slate-500 mt-2">
            No terminal profiles available. Create one in the Terminal page.
          </p>
        )}
        {selectedTerminalProfile && (
          <div className="mt-3">
            <TerminalSecurityCard
              name={selectedTerminalProfile.name}
              description={selectedTerminalProfile.description}
              allowedCommands={selectedTerminalProfile.settings?.securitySettings?.allowedCommands}
              allowedReadDirectories={selectedTerminalProfile.settings?.securitySettings?.allowedReadDirectories}
              allowedWriteDirectories={selectedTerminalProfile.settings?.securitySettings?.allowedWriteDirectories}
              variant="preview"
              showProfileTypePrefix={false}
            />
          </div>
        )}
      </div>

      {/* Desktop & App Access Section */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <Monitor className="w-4 h-4 text-indigo-400" />
          <h3 className="text-sm font-semibold text-slate-100">Desktop App Profile</h3>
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
          <div className="mt-3">
            <DesktopAppSecurityCard
              name={selectedDesktopAppProfile.name}
              description={selectedDesktopAppProfile.description}
              allowedAppIds={selectedDesktopAppProfile.settings?.securitySettings?.allowedAppIds}
              variant="preview"
              showProfileTypePrefix={false}
            />
          </div>
        )}
      </div>
    </div>
  );
}
