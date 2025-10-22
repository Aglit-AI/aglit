import { AgentSecurityConfig } from '@aglit-ai/types';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Agent } from '../../../../stores/agentStore';
import { AgentSecurity } from '../shared/AgentSecurity';
import { ApiKeysPanel } from '../shared/ApiKeysPanel';

interface SecurityTabProps {
  item: Agent;
  onSecurityConfigChange: (securityConfig: AgentSecurityConfig) => void;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  securityConfigOverride?: AgentSecurityConfig | null;
}

export function SecurityTab({
  item,
  onSecurityConfigChange,
  onSave,
  onRevert,
  saveStatus,
  securityConfigOverride,
}: SecurityTabProps) {
  const isSystemAgent = item?.categories?.includes('System') ?? false;
  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Sandbox Profiles"
        description="Control which browser and container profiles this agent will launch with."
      >
        <AgentSecurity
          agent={item}
          onSecurityConfigChange={onSecurityConfigChange}
          onSave={onSave}
          onRevert={onRevert}
          saveStatus={saveStatus}
          securityConfigOverride={securityConfigOverride}
          disabled={isSystemAgent}
        />
      </DetailSectionCard>

      <DetailSectionCard
        title="API Keys"
        description="Generate and manage API keys for accessing this agent from external systems."
      >
        <ApiKeysPanel agent={item} />
      </DetailSectionCard>
    </div>
  );
}
