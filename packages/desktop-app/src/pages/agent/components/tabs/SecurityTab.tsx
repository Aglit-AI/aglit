import { AgentSecurityConfig } from '@aglit-ai/types';
import { KeyRound } from 'lucide-react';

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
    <div className="py-6">
      <div className="grid gap-6 grid-cols-1 sm:grid-cols-2 auto-rows-fr">
        <AgentSecurity
          agent={item}
          onSecurityConfigChange={onSecurityConfigChange}
          onSave={onSave}
          onRevert={onRevert}
          saveStatus={saveStatus}
          securityConfigOverride={securityConfigOverride}
          disabled={isSystemAgent}
        />

        <DetailSectionCard
          title="API Keys"
          description="Generate and manage API keys for accessing this agent from external systems."
          className="h-full"
          titleIcon={<KeyRound className="w-4 h-4 text-amber-300" />}
        >
          <ApiKeysPanel agent={item} />
        </DetailSectionCard>
      </div>
    </div>
  );
}
