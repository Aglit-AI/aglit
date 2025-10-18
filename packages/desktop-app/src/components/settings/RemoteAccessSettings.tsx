/**
 * Remote Access Settings Component
 *
 * Allows users to enable/disable full remote access for public agents and chats.
 * Requires a paid plan (Pro, Business, or Enterprise).
 */

import { useState, useEffect } from 'react';
import api from '@/hooks/api';
import { useUserContext } from '@/hooks/useUser';
import { Globe, Lock, AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';

interface RemoteAccessSettingsResponse {
  success: boolean;
  settings: {
    enableFullRemoteAccess: boolean;
    plan: string;
  };
}

interface UpdateRemoteAccessResponse {
  success: boolean;
  message?: string;
  user?: {
    enableFullRemoteAccess: boolean;
  };
}

export function RemoteAccessSettings() {
  const { subscription } = useUserContext();
  const [enableFullRemoteAccess, setEnableFullRemoteAccess] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Check if user has paid plan
  const hasPaidPlan = subscription.plan && subscription.plan !== 'Free';
  const currentPlan = subscription.plan || 'Free';

  // Load current settings
  useEffect(() => {
    loadSettings();
  }, []);

  const loadSettings = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const response = await api.call<RemoteAccessSettingsResponse>({
        method: 'GET',
        path: '/user/settings',
      });

      if (response.success) {
        setEnableFullRemoteAccess(response.settings.enableFullRemoteAccess || false);
      }
    } catch (err: any) {
      console.error('Failed to load remote access settings:', err);
      setError('Failed to load settings');
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggle = async (enabled: boolean) => {
    // Prevent enabling if user doesn't have paid plan
    if (enabled && !hasPaidPlan) {
      setError('Full remote access requires a paid plan. Please upgrade to Pro, Business, or Enterprise.');
      return;
    }

    try {
      setIsSaving(true);
      setError(null);
      setSuccessMessage(null);

      const response = await api.call<UpdateRemoteAccessResponse>({
        method: 'PUT',
        path: '/user/settings/remote-access',
        body: {
          enableFullRemoteAccess: enabled,
        },
      });

      if (response.success) {
        setEnableFullRemoteAccess(enabled);
        setSuccessMessage(
          enabled
            ? 'Full remote access enabled successfully!'
            : 'Full remote access disabled.'
        );

        // Clear success message after 3 seconds
        setTimeout(() => setSuccessMessage(null), 3000);
      } else {
        setError('Failed to update setting');
      }
    } catch (err: any) {
      console.error('Failed to update remote access setting:', err);

      // Handle specific error messages from API
      if (err.response?.error === 'Forbidden') {
        setError(err.response.message || 'Requires a paid plan');
      } else {
        setError('Failed to update setting');
      }

      // Revert the toggle
      setEnableFullRemoteAccess(!enabled);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="bg-gray-800/50 rounded-lg p-6 border border-gray-700">
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
          <span className="ml-2 text-gray-400">Loading settings...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-gray-800/50 rounded-lg p-6 border border-gray-700">
      {/* Header */}
      <div className="flex items-start justify-between mb-4">
        <div className="flex items-start space-x-3">
          <div className="p-2 bg-blue-500/10 rounded-lg">
            <Globe className="w-5 h-5 text-blue-400" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-white">Full Remote Access</h3>
            <p className="text-sm text-gray-400 mt-1">
              Share your agents and conversations publicly with authenticated users
            </p>
          </div>
        </div>
      </div>

      {/* Plan Badge */}
      <div className="mb-4 flex items-center space-x-2">
        <span className="text-xs text-gray-400">Current Plan:</span>
        <span
          className={`px-2 py-1 rounded text-xs font-medium ${
            hasPaidPlan
              ? 'bg-green-500/10 text-green-400 border border-green-500/20'
              : 'bg-gray-700/50 text-gray-400 border border-gray-600'
          }`}
        >
          {currentPlan}
        </span>
      </div>

      {/* Toggle */}
      <div className="flex items-center justify-between p-4 bg-gray-900/50 rounded-lg mb-4">
        <div className="flex items-center space-x-3">
          {enableFullRemoteAccess ? (
            <CheckCircle2 className="w-5 h-5 text-green-400" />
          ) : (
            <Lock className="w-5 h-5 text-gray-500" />
          )}
          <span className="text-sm font-medium text-white">
            {enableFullRemoteAccess ? 'Enabled' : 'Disabled'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => handleToggle(!enableFullRemoteAccess)}
          disabled={isSaving || (!hasPaidPlan && !enableFullRemoteAccess)}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900 ${
            enableFullRemoteAccess
              ? 'bg-blue-600'
              : hasPaidPlan
                ? 'bg-gray-600'
                : 'bg-gray-700 opacity-50'
          } ${isSaving ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              enableFullRemoteAccess ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* Upgrade Notice for Free Users */}
      {!hasPaidPlan && (
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-4 mb-4">
          <div className="flex items-start space-x-2">
            <AlertCircle className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-amber-400">Paid Plan Required</p>
              <p className="text-xs text-amber-400/80 mt-1">
                Upgrade to Pro, Business, or Enterprise to enable full remote access.
              </p>
              <a
                href="https://aglit.ai/pricing"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block mt-2 text-xs font-medium text-amber-300 hover:text-amber-200 underline"
              >
                View Plans →
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 mb-4">
          <div className="flex items-start space-x-2">
            <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-red-400">{error}</p>
          </div>
        </div>
      )}

      {/* Success Message */}
      {successMessage && (
        <div className="bg-green-500/10 border border-green-500/20 rounded-lg p-3 mb-4">
          <div className="flex items-start space-x-2">
            <CheckCircle2 className="w-4 h-4 text-green-400 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-green-400">{successMessage}</p>
          </div>
        </div>
      )}

      {/* Features List */}
      <div className="text-sm text-gray-400 space-y-2">
        <p className="font-medium text-gray-300">When enabled, you can:</p>
        <ul className="space-y-1 ml-4">
          <li className="flex items-start">
            <span className="mr-2">•</span>
            <span>Share all your agents publicly via API</span>
          </li>
          <li className="flex items-start">
            <span className="mr-2">•</span>
            <span>Share all your conversation history</span>
          </li>
          <li className="flex items-start">
            <span className="mr-2">•</span>
            <span>Access public web interface with your agents and chats</span>
          </li>
        </ul>
      </div>
    </div>
  );
}
