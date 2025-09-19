import React, { useState, useEffect } from 'react';
import { Plus, Trash2, Mail, Shield, Users, AlertTriangle } from 'lucide-react';
import { Agent } from '@/stores/agentStore';
import { GradientButton } from '../universal/GradientButton';
import api from '@/services/api';

interface AccessControlConfig {
  allowedEmails: string[];
  allowedDomains: string[];
}

interface AccessControlPanelProps {
  agent: Agent;
}

export function AccessControlPanel({ agent }: AccessControlPanelProps) {
  const [config, setConfig] = useState<AccessControlConfig>({
    allowedEmails: [],
    allowedDomains: [],
  });
  const [newEmail, setNewEmail] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load current access control configuration
  useEffect(() => {
    const loadConfig = async () => {
      try {
        setLoading(true);
        const response = await api.get(`/agents/${agent.id}/access-control`);
        if (response.data) {
          setConfig(response.data);
        }
      } catch (err) {
        console.warn('Access control config not found, using defaults');
      } finally {
        setLoading(false);
      }
    };

    loadConfig();
  }, [agent.id]);

  const saveConfig = async () => {
    try {
      setSaving(true);
      setError(null);
      await api.put(`/agents/${agent.id}/access-control`, config);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration');
    } finally {
      setSaving(false);
    }
  };

  const addEmail = () => {
    if (newEmail && !config.allowedEmails.includes(newEmail)) {
      setConfig(prev => ({
        ...prev,
        allowedEmails: [...prev.allowedEmails, newEmail],
      }));
      setNewEmail('');
    }
  };

  const removeEmail = (email: string) => {
    setConfig(prev => ({
      ...prev,
      allowedEmails: prev.allowedEmails.filter(e => e !== email),
    }));
  };

  const addDomain = () => {
    if (newDomain && !config.allowedDomains.includes(newDomain)) {
      setConfig(prev => ({
        ...prev,
        allowedDomains: [...prev.allowedDomains, newDomain],
      }));
      setNewDomain('');
    }
  };

  const removeDomain = (domain: string) => {
    setConfig(prev => ({
      ...prev,
      allowedDomains: prev.allowedDomains.filter(d => d !== domain),
    }));
  };

  if (loading) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center">
        <div className="text-gray-500">Loading access control settings...</div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 p-8 pb-0 space-y-8">
        {/* Header */}
        <div>
          <h2 className="text-2xl font-semibold text-gray-900 dark:text-gray-100 mb-2">
            Access Control
          </h2>
          <p className="text-gray-600 dark:text-gray-400">
            Control who can access this agent by specifying allowed email addresses and domains.
          </p>
        </div>

        {error && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
            <div className="flex items-center gap-2 text-red-800 dark:text-red-200">
              <AlertTriangle size={16} />
              <span className="font-medium">Error</span>
            </div>
            <p className="text-red-700 dark:text-red-300 mt-1">{error}</p>
          </div>
        )}

        {/* Email Whitelist */}
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Mail className="text-green-500" size={20} />
                <h3 className="font-medium text-gray-900 dark:text-gray-100">
                  Allowed Email Addresses
                </h3>
              </div>

              <div className="flex gap-2">
                <input
                  type="email"
                  placeholder="user@example.com"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && addEmail()}
                  className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <button
                  onClick={addEmail}
                  disabled={!newEmail}
                  className="px-4 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                >
                  <Plus size={16} />
                  Add
                </button>
              </div>

              <div className="space-y-2">
                {config.allowedEmails.map((email) => (
                  <div
                    key={email}
                    className="flex items-center justify-between bg-gray-50 dark:bg-gray-800 rounded-lg px-4 py-2"
                  >
                    <span className="text-gray-900 dark:text-gray-100">{email}</span>
                    <button
                      onClick={() => removeEmail(email)}
                      className="text-red-500 hover:text-red-700 p-1"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
                {config.allowedEmails.length === 0 && (
                  <p className="text-gray-500 italic">No email addresses added yet</p>
                )}
              </div>
            </div>

            {/* Domain Whitelist */}
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Users className="text-purple-500" size={20} />
                <h3 className="font-medium text-gray-900 dark:text-gray-100">
                  Allowed Email Domains
                </h3>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="company.com"
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && addDomain()}
                  className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <button
                  onClick={addDomain}
                  disabled={!newDomain}
                  className="px-4 py-2 bg-purple-500 text-white rounded-md hover:bg-purple-600 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                >
                  <Plus size={16} />
                  Add
                </button>
              </div>

              <div className="space-y-2">
                {config.allowedDomains.map((domain) => (
                  <div
                    key={domain}
                    className="flex items-center justify-between bg-gray-50 dark:bg-gray-800 rounded-lg px-4 py-2"
                  >
                    <span className="text-gray-900 dark:text-gray-100">@{domain}</span>
                    <button
                      onClick={() => removeDomain(domain)}
                      className="text-red-500 hover:text-red-700 p-1"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
                {config.allowedDomains.length === 0 && (
                  <p className="text-gray-500 italic">No domains added yet</p>
                )}
              </div>
            </div>

      </div>

      {/* Save Button */}
      <div className="p-8 bg-gray-50 dark:bg-gray-800/30 border-t border-gray-200 dark:border-gray-700">
        <div className="flex justify-end">
          <GradientButton
            onClick={saveConfig}
            disabled={saving}
            className="px-6 py-2"
          >
            {saving ? 'Saving...' : 'Save Access Control Settings'}
          </GradientButton>
        </div>
      </div>
    </div>
  );
}