import React from 'react';
import { Users } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { Agent } from '../../../../stores/agentStore';
import { ApiKeysPanel } from '../../../../components/agents/ApiKeysPanel';

interface ApiKeysTabProps {
  item: Agent;
}

export function ApiKeysTab({ item }: ApiKeysTabProps) {
  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <h3 className={typography.sectionHeader}>
          <Users size={20} className="text-purple-500" />
          API Keys
        </h3>
        <p className={typography.small}>
          Manage API keys and authentication for this agent
        </p>

        <ApiKeysPanel agent={item} />
      </div>
    </div>
  );
}