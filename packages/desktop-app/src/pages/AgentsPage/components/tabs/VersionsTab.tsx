import React from 'react';
import { Clock } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { Agent } from '../../../../stores/agentStore';
import { AgentVersions } from '../../../../components/agents/AgentVersions';

interface VersionsTabProps {
  item: Agent;
}

export function VersionsTab({ item }: VersionsTabProps) {
  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <h3 className={typography.sectionHeader}>
          <Clock size={20} className="text-orange-500" />
          Version History
        </h3>
        <p className={typography.small}>
          View and manage different versions of this agent
        </p>

        <AgentVersions agent={item} />
      </div>
    </div>
  );
}