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
    <div className={typography.container}>
      <div className={typography.section}>
        <h3 className={typography.sectionHeader}>
          <Shield size={20} className="text-red-500" />
          Security Configuration
        </h3>
        <p className={typography.small}>
          Configure security settings and access controls for this agent
        </p>

        <AgentSecurity
          agent={item}
          onSecurityConfigChange={onSecurityConfigChange}
          onSave={onSave}
          onRevert={onRevert}
          saveStatus={saveStatus}
        />
      </div>
    </div>
  );
}