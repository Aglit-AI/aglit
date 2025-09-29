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
    <div className={`${typography.container} bg-neutral-100 dark:bg-neutral-800 min-h-full`}>
      <div className={typography.section}>
        <ApiKeysPanel agent={item} />
      </div>
    </div>
  );
}