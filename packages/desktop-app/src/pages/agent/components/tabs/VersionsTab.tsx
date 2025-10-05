import { typography } from '../../../../components/layouts';
import { Agent } from '../../../../stores/agentStore';
import { AgentVersions } from '../shared/AgentVersions';

interface VersionsTabProps {
  item: Agent;
}

export function VersionsTab({ item }: VersionsTabProps) {
  return (
    <div className={`${typography.container} bg-neutral-100 dark:bg-neutral-800 min-h-full`}>
      <div className={typography.section}>
        <AgentVersions agent={item} />
      </div>
    </div>
  );
}
