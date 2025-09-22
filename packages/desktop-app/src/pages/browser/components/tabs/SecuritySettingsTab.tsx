import React from 'react';
import { Shield } from 'lucide-react';
import { typography } from '../../../../components/layouts';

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
}

export function SecuritySettingsTab({ item }: SecuritySettingsTabProps) {
  const securitySettings = item.settings?.securitySettings;
  const networkAccessControls = item.settings?.networkAccessControls;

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

  if (!hasRestrictions) {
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
            <div className="space-y-2">
              <h4 className={typography.fieldLabel}>
                Allowed Origins
              </h4>
              <div className={typography.infoBox.green}>
                <div className={typography.infoText.green}>
                  {allowedOrigins.map((origin, index) => (
                    <div key={index} className="flex items-center gap-2 mb-1 last:mb-0">
                      <span className="text-green-500">✅</span>
                      <code className={typography.codeInline}>{origin}</code>
                    </div>
                  ))}
                </div>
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