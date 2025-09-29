import React, { useState } from 'react';
import { Plus, Shield, Trash2, X } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import api from '../../../../hooks/api';

interface BrowserSecuritySettings {
  allowedOrigins?: string[];
}

interface NetworkAccessControls {
  allowAllByDefault?: boolean;
  allowedDomains?: string[];
  allowedURLPatterns?: string[];
}

interface BrowserProfile {
  id: string;
  name: string;
  settings?: {
    securitySettings?: BrowserSecuritySettings;
    networkAccessControls?: NetworkAccessControls;
  };
}

interface SecuritySettingsTabProps {
  item: BrowserProfile;
  onUpdate?: () => void;
}

export function SecuritySettingsTab({ item, onUpdate }: SecuritySettingsTabProps) {
  const securitySettings = item.settings?.securitySettings;
  const networkAccessControls = item.settings?.networkAccessControls;

  // State for editing
  const [isEditing, setIsEditing] = useState(false);
  const [editingOrigins, setEditingOrigins] = useState<string[]>([]);
  const [newOrigin, setNewOrigin] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Determine the effective allowed origins from either format
  let allowedOrigins: string[] = [];
  let hasRestrictions = false;

  if (securitySettings?.allowedOrigins) {
    allowedOrigins = securitySettings.allowedOrigins;
    hasRestrictions = allowedOrigins.length > 0;
  } else if (networkAccessControls) {
    // Convert legacy format to display format
    if (!networkAccessControls.allowAllByDefault && networkAccessControls.allowedDomains?.length) {
      allowedOrigins = [
        ...networkAccessControls.allowedDomains.map(domain => `http://${domain}:*`),
        ...networkAccessControls.allowedDomains.map(domain => `https://${domain}:*`)
      ];
      hasRestrictions = true;
    }
    // Also include explicit URL patterns if available
    if (networkAccessControls.allowedURLPatterns?.length) {
      allowedOrigins = [...allowedOrigins, ...networkAccessControls.allowedURLPatterns];
      hasRestrictions = true;
    }
  }

  // Helper functions for editing
  const startEditing = () => {
    setEditingOrigins([...allowedOrigins]);
    setIsEditing(true);
  };

  const cancelEditing = () => {
    setIsEditing(false);
    setEditingOrigins([]);
    setNewOrigin('');
  };

  const addOrigin = () => {
    const trimmedOrigin = newOrigin.trim();
    if (trimmedOrigin && !editingOrigins.includes(trimmedOrigin)) {
      setEditingOrigins(prev => [...prev, trimmedOrigin]);
      setNewOrigin('');
    }
  };

  const removeOrigin = (index: number) => {
    setEditingOrigins(prev => prev.filter((_, i) => i !== index));
  };

  const saveChanges = async () => {
    setIsSaving(true);
    try {
      const updatedSettings = {
        ...item.settings,
        securitySettings: {
          ...securitySettings,
          allowedOrigins: editingOrigins
        }
      };

      await api.call({
        method: 'PUT',
        path: '/browser-profiles/:profileId',
        params: { profileId: item.id },
        body: {
          settings: updatedSettings
        }
      });

      setIsEditing(false);
      setEditingOrigins([]);
      onUpdate?.();
    } catch (error) {
      console.error('Failed to update security settings:', error);
      // TODO: Show error notification
    } finally {
      setIsSaving(false);
    }
  };

  if (!hasRestrictions && !isEditing) {
    return (
      <div className={typography.container}>
        <div className={typography.emptyState.container}>
          <Shield className={typography.emptyState.icon} />
          <h3 className={typography.emptyState.title}>
            No Security Restrictions
          </h3>
          <p className={typography.emptyState.description}>
            This browser profile allows access to all websites and origins.
            No specific restrictions are configured.
          </p>
          <button
            onClick={startEditing}
            className="mt-4 px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg transition-colors flex items-center gap-2"
          >
            <Shield size={16} />
            Add Security Settings
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <div className="flex items-center justify-between mb-4">
            <h3 className={typography.sectionHeader}>
              <Shield size={20} className="text-red-500" />
              Security Configuration
            </h3>
            {!isEditing && (hasRestrictions || allowedOrigins.length > 0) && (
              <button
                onClick={startEditing}
                className="px-3 py-1 text-sm bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-neutral-700 dark:text-neutral-300 rounded-lg transition-colors"
              >
                Edit
              </button>
            )}
          </div>

          <div className={typography.card}>
            <div className="space-y-4">
              <div>
                <h4 className={typography.fieldLabel}>
                  Allowed Origins
                </h4>

                {isEditing ? (
                  <div className="space-y-3">
                    {/* Editing origins list */}
                    <div className="space-y-2">
                      {editingOrigins.map((origin, index) => (
                        <div key={index} className="flex items-center gap-2 p-2 bg-neutral-50 dark:bg-neutral-800 rounded-lg">
                          <code className={`${typography.codeInline} flex-1`}>{origin}</code>
                          <button
                            onClick={() => removeOrigin(index)}
                            className="p-1 text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors"
                            title="Remove origin"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      ))}
                    </div>

                    {/* Add new origin */}
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newOrigin}
                        onChange={(e) => setNewOrigin(e.target.value)}
                        onKeyPress={(e) => e.key === 'Enter' && addOrigin()}
                        placeholder="https://example.com or https://*.example.com"
                        className="flex-1 px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                      />
                      <button
                        onClick={addOrigin}
                        disabled={!newOrigin.trim()}
                        className="px-3 py-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg transition-colors flex items-center gap-1"
                      >
                        <Plus size={16} />
                        Add
                      </button>
                    </div>

                    {/* Action buttons */}
                    <div className="flex justify-end gap-2 pt-2 border-t border-neutral-200 dark:border-neutral-700">
                      <button
                        onClick={cancelEditing}
                        disabled={isSaving}
                        className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 disabled:opacity-50 rounded-lg transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={saveChanges}
                        disabled={isSaving}
                        className="px-4 py-2 text-sm font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors"
                      >
                        {isSaving ? 'Saving...' : 'Save Changes'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className={typography.infoBox.green}>
                    <div className={typography.infoText.green}>
                      {(allowedOrigins.length > 0 ? allowedOrigins : ['No restrictions configured']).map((origin, index) => (
                        <div key={index} className="flex items-center gap-2 mb-1 last:mb-0">
                          <span className={allowedOrigins.length > 0 ? "text-green-500" : "text-neutral-500"}>
                            {allowedOrigins.length > 0 ? "✅" : "ℹ️"}
                          </span>
                          <code className={typography.codeInline}>{origin}</code>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>
            Security Notes
          </h3>
          <div className={typography.infoBox.blue}>
            <div className={typography.infoText.blue}>
              <div className="space-y-2">
                <p>
                  <strong>Allowed Origins:</strong> Only these origins will be permitted.
                  All other origins will be blocked automatically.
                </p>
                <p>
                  <strong>Wildcards:</strong> Use patterns like <code className={typography.codeInline}>https://*.example.com</code> to
                  match subdomains, or <code className={typography.codeInline}>http://localhost:*</code> to match any localhost port.
                </p>
                <p>
                  <strong>Empty List:</strong> If no allowed origins are specified, all websites are accessible.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}