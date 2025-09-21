import React from 'react';
import { Shield } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface BrowserSecuritySettings {
  allowedOrigins?: string[];
  blockedOrigins?: string[];
}

interface BrowserProfile {
  id: string;
  name: string;
  settings?: {
    securitySettings?: BrowserSecuritySettings;
  };
}

interface SecuritySettingsTabProps {
  item: BrowserProfile;
}

export function SecuritySettingsTab({ item }: SecuritySettingsTabProps) {
  const securitySettings = item.settings?.securitySettings;

  if (!securitySettings) {
    return (
      <div className={typography.container}>
        <div className={typography.emptyState.container}>
          <Shield className={typography.emptyState.icon} />
          <h3 className={typography.emptyState.title}>
            No Security Settings
          </h3>
          <p className={typography.emptyState.description}>
            This browser profile does not have any security restrictions configured.
            All websites and origins are allowed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>
            <Shield size={20} className="text-red-500" />
            Security Configuration
          </h3>
          <div className={typography.card}>

            {securitySettings.blockedOrigins && securitySettings.blockedOrigins.length > 0 && (
              <div className="space-y-2">
                <h4 className={typography.fieldLabel}>
                  Blocked Origins
                </h4>
                <div className={typography.infoBox.red}>
                  <div className={typography.infoText.red}>
                    {securitySettings.blockedOrigins.map((origin, index) => (
                      <div key={index} className="flex items-center gap-2 mb-1 last:mb-0">
                        <span className="text-red-500">🚫</span>
                        <code className={typography.codeInline}>{origin}</code>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {securitySettings.allowedOrigins && securitySettings.allowedOrigins.length > 0 && (
              <div className="space-y-2">
                <h4 className={typography.fieldLabel}>
                  Allowed Origins
                </h4>
                <div className={typography.infoBox.green}>
                  <div className={typography.infoText.green}>
                    {securitySettings.allowedOrigins.map((origin, index) => (
                      <div key={index} className="flex items-center gap-2 mb-1 last:mb-0">
                        <span className="text-green-500">✅</span>
                        <code className={typography.codeInline}>{origin}</code>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {(!securitySettings.allowedOrigins || securitySettings.allowedOrigins.length === 0) &&
             (!securitySettings.blockedOrigins || securitySettings.blockedOrigins.length === 0) && (
              <div className="text-center py-4">
                <p className={typography.small}>
                  No specific origin restrictions configured.
                </p>
              </div>
            )}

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
                  <strong>Allowed Origins:</strong> If specified, only these origins will be permitted.
                  All other origins will be blocked.
                </p>
                <p>
                  <strong>Blocked Origins:</strong> These specific origins will be denied access,
                  while all others are allowed.
                </p>
                <p>
                  <strong>Wildcards:</strong> Use patterns like <code className={typography.codeInline}>https://*.example.com</code> to
                  match subdomains.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}