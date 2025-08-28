import React from 'react';
import { IntegrationCard } from './IntegrationCard';
import { GoogleSuiteLogo, DatadogLogo, LinearLogo } from './IntegrationLogos';
import { IntegrationCard as IntegrationCardType } from './types';

interface IntegrationsSectionProps {
  integrations?: IntegrationCardType[];
  onIntegrationClick?: (_key: string) => void;
  className?: string;
}

export function IntegrationsSection({ 
  integrations = [
    { key: "gsuite", title: "Connect GSuite", desc: "Calendar & Drive", Logo: GoogleSuiteLogo },
    { key: "datadog", title: "Connect Datadog", desc: "Monitors & incidents", Logo: DatadogLogo },
    { key: "linear", title: "Connect Linear", desc: "Issues & roadmaps", Logo: LinearLogo },
  ],
  onIntegrationClick,
  className = "" 
}: IntegrationsSectionProps) {
  return (
    <div className={className}>
      <h2 className="mt-12 mb-4 text-sm font-semibold text-accent-yellow-dark tracking-wide uppercase">
        Create new tools for your agents
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
        {integrations.map((integration) => {
          const { key, ...integrationProps } = integration;
          return (
            <IntegrationCard
              key={key}
              {...integrationProps}
              onClick={() => onIntegrationClick?.(key)}
            />
          );
        })}
      </div>
    </div>
  );
}
