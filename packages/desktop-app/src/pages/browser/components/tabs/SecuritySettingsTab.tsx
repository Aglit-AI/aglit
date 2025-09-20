import React from 'react';
import { Shield } from 'lucide-react';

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
      <div className="p-6">
        <div className="text-center py-12">
          <Shield className="w-12 h-12 text-neutral-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            No Security Settings
          </h3>
          <p className="text-neutral-600 dark:text-neutral-400 max-w-md mx-auto">
            This browser profile does not have any security restrictions configured.
            All websites and origins are allowed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6">
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4 flex items-center gap-2">
            <Shield size={20} className="text-blue-500" />
            Security Configuration
          </h3>
          <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg space-y-4">

            {securitySettings.blockedOrigins && securitySettings.blockedOrigins.length > 0 && (
              <div>
                <h4 className="text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                  Blocked Origins
                </h4>
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded p-3">
                  <div className="text-sm text-red-800 dark:text-red-300 space-y-1">
                    {securitySettings.blockedOrigins.map((origin, index) => (
                      <div key={index} className="font-mono text-xs flex items-center gap-2">
                        <span className="text-red-500">🚫</span>
                        {origin}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {securitySettings.allowedOrigins && securitySettings.allowedOrigins.length > 0 && (
              <div>
                <h4 className="text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                  Allowed Origins
                </h4>
                <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded p-3">
                  <div className="text-sm text-green-800 dark:text-green-300 space-y-1">
                    {securitySettings.allowedOrigins.map((origin, index) => (
                      <div key={index} className="font-mono text-xs flex items-center gap-2">
                        <span className="text-green-500">✅</span>
                        {origin}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {(!securitySettings.allowedOrigins || securitySettings.allowedOrigins.length === 0) &&
             (!securitySettings.blockedOrigins || securitySettings.blockedOrigins.length === 0) && (
              <div className="text-center py-4">
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  No specific origin restrictions configured.
                </p>
              </div>
            )}

          </div>
        </div>

        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
            Security Notes
          </h3>
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
            <div className="text-sm text-blue-800 dark:text-blue-300 space-y-2">
              <p>
                <strong>Allowed Origins:</strong> If specified, only these origins will be permitted.
                All other origins will be blocked.
              </p>
              <p>
                <strong>Blocked Origins:</strong> These specific origins will be denied access,
                while all others are allowed.
              </p>
              <p>
                <strong>Wildcards:</strong> Use patterns like <code>https://*.example.com</code> to
                match subdomains.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}