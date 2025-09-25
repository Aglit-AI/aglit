import { useEffect, useState } from 'react';

import { Globe, Save, Terminal } from 'lucide-react';

import { AgentSecurityConfig } from '../../../shared/types/agent-types';
import { TerminalProfile } from '../../../shared/types/terminal-types';
import api from '../../hooks/api';
import { Agent } from '../../stores/agentStore';
import { GradientButton } from '../universal/GradientButton';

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
}

export function AgentSecurity({
  agent,
  onSecurityConfigChange,
  onSave,
  onRevert,
  saveStatus,
}: AgentSecurityProps) {
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>([]);
  const [terminalProfiles, setTerminalProfiles] = useState<TerminalProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Load profiles on component mount
  useEffect(() => {
    loadProfiles();
  }, []);

  const loadProfiles = async () => {
    try {
      setLoading(true);
      setError(null);

      // Load browser profiles
      try {
        const browserResponse = await api.call({ method: 'GET', path: '/browser-profiles/' });
        setBrowserProfiles(browserResponse.profiles || []);
      } catch (browserError) {
        console.warn('Browser profiles not available:', browserError);
        setBrowserProfiles([]);
      }

      // Load terminal profiles
      try {
        const terminalResponse = await api.call<{ profiles: any[] }>({ method: 'GET', path: '/terminals/profiles' });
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
    } catch (err) {
      console.error('Failed to load profiles:', err);
      setError('Failed to load profile data');
    } finally {
      setLoading(false);
    }
  };

  const handleBrowserProfileChange = (profileId: string) => {
    const updatedConfig = {
      ...agent.securityConfig,
      browserProfileId: profileId || undefined,
    };
    onSecurityConfigChange(updatedConfig);
  };

  const handleTerminalProfileChange = (profileId: string) => {
    const updatedConfig = {
      ...agent.securityConfig,
      terminalProfileId: profileId || undefined,
    };
    onSecurityConfigChange(updatedConfig);
  };

  if (loading) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-center py-16">
          <div className="text-sm text-neutral-600 dark:text-neutral-400">
            Loading security profiles...
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-center py-16">
          <div className="text-center max-w-md">
            <div className="text-sm text-red-600 font-medium mb-2">Error loading profiles</div>
            <div className="text-xs text-neutral-500 dark:text-neutral-400 mb-4">
              {error}
            </div>
            <GradientButton
              onClick={loadProfiles}
              variant="light"
              size="sm"
            >
              Retry
            </GradientButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 p-8 pb-0">
        <div className="max-w-4xl">
          <div className="space-y-6">
            {/* Browser Profile Section */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Globe className="w-4 h-4 text-blue-500" />
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  Browser Profile
                </h3>
              </div>
              <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                Select which browser profile to use for web automation tasks
              </p>
              <select
                value={agent.securityConfig?.browserProfileId || ''}
                onChange={(e) => handleBrowserProfileChange(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              >
                <option value="">Default Browser Profile</option>
                {browserProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}{profile.description ? ` • ${profile.description}` : ''}
                  </option>
                ))}
              </select>
              {browserProfiles.length === 0 && (
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                  No browser profiles available. Create one in the Browser page.
                </p>
              )}
            </div>

            {/* Terminal Profile Section - temporarily hidden */}
            {false && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Terminal className="w-4 h-4 text-green-500" />
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  Terminal Profile
                </h3>
              </div>
              <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                Select which terminal profile to use for command execution
              </p>
              <select
                value={agent.securityConfig?.terminalProfileId || ''}
                onChange={(e) => handleTerminalProfileChange(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              >
                <option value="">Default Terminal Profile</option>
                {terminalProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}{profile.description ? ` • ${profile.description}` : ''}
                  </option>
                ))}
              </select>
              {terminalProfiles.length === 0 && (
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                  No terminal profiles available. Create one in the Terminal page.
                </p>
              )}
            </div>
            )}
          </div>
        </div>
      </div>

      {/* Save/Revert buttons */}
      <div className="panel-footer px-8 py-3">
        <div className="flex justify-between">
          <button
            onClick={onRevert}
            disabled={saveStatus === 'saving'}
            className="px-3 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-lg text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 font-medium transition-colors"
          >
            Reset
          </button>
          <GradientButton
            onClick={onSave}
            disabled={saveStatus === 'saving'}
            variant="light"
            size="sm"
          >
            <Save size={14} />
            {saveStatus === 'saving'
              ? 'Saving...'
              : saveStatus === 'saved'
                ? 'Saved'
                : 'Save'}
          </GradientButton>
        </div>
      </div>
    </div>
  );
}
