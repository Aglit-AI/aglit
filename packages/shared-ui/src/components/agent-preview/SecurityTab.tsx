/**
 * Security tab component for displaying agent security profiles.
 * Uses shared security card components for consistent styling.
 */
import type { PublishableProfileSummary } from '@aglit-ai/types';
import { Shield } from 'lucide-react';
import { BrowserSecurityCard } from '../security/BrowserSecurityCard';
import { DesktopAppSecurityCard } from '../security/DesktopAppSecurityCard';
import { TerminalSecurityCard } from '../security/TerminalSecurityCard';

export interface SecurityTabProps {
  /** Browser security profile */
  browserProfile?: PublishableProfileSummary | null;
  /** Terminal/container security profile */
  terminalProfile?: Omit<PublishableProfileSummary, 'allowedOrigins'> | null;
  /** Desktop app automation security profile */
  desktopAppProfile?: Omit<PublishableProfileSummary, 'allowedOrigins'> | null;
  /** Additional CSS class names */
  className?: string;
}

export function SecurityTab({
  browserProfile,
  terminalProfile,
  desktopAppProfile,
  className = '',
}: SecurityTabProps) {
  const hasSecurityConfig = browserProfile || terminalProfile || desktopAppProfile;

  return (
    <div className={`space-y-4 ${className}`}>
      <div className="flex items-center gap-2 text-blue-200/60 text-sm">
        <Shield className="h-4 w-4" />
        <span>Security Configuration</span>
      </div>
      {hasSecurityConfig ? (
        <div className="space-y-3">
          {/* Browser Profile */}
          {browserProfile && (
            <BrowserSecurityCard
              name={browserProfile.name}
              description={browserProfile.description}
              allowedOrigins={browserProfile.allowedOrigins}
              variant="preview"
            />
          )}

          {/* Terminal Profile */}
          {terminalProfile && (
            <TerminalSecurityCard
              name={terminalProfile.name}
              description={terminalProfile.description}
              allowedCommands={terminalProfile.allowedCommands}
              allowedReadDirectories={terminalProfile.allowedReadDirectories}
              allowedWriteDirectories={terminalProfile.allowedWriteDirectories}
              variant="preview"
            />
          )}

          {/* Desktop App Profile */}
          {desktopAppProfile && (
            <DesktopAppSecurityCard
              name={desktopAppProfile.name}
              description={desktopAppProfile.description}
              allowedAppIds={desktopAppProfile.allowedAppIds}
              variant="preview"
            />
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-4">
          <p className="text-sm text-yellow-200/80">
            No security profiles configured. This agent may have unrestricted access to
            browser, terminal, and desktop applications.
          </p>
        </div>
      )}
    </div>
  );
}

export default SecurityTab;
