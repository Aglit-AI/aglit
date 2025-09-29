import React from 'react';
import { Shield } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { Agent } from '../../../../stores/agentStore';
import { AgentSecurity } from '../../../../components/agents/AgentSecurity';
import { AgentSecurityConfig } from '../../../../../shared/types/agent-types';

interface SecurityTabProps {
  item: Agent;
  onSecurityConfigChange: (securityConfig: AgentSecurityConfig) => void;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
}

export function SecurityTab({
  item,
  onSecurityConfigChange,
  onSave,
  onRevert,
  saveStatus,
}: SecurityTabProps) {
  return (
    <div className={`${typography.container} bg-neutral-100 dark:bg-neutral-800 min-h-full`}>
      <div className={typography.section}>
        <AgentSecurity
          agent={item}
          onSecurityConfigChange={onSecurityConfigChange}
          onSave={onSave}
          onRevert={onRevert}
          saveStatus={saveStatus}
          disabled={item?.isDefault || false}
        />
      </div>
    </div>
  );
}