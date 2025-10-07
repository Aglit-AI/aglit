import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Agent } from '../../../../stores/agentStore';
import { AgentVersions } from '../shared/AgentVersions';

interface VersionsTabProps {
  item: Agent;
}

export function VersionsTab({ item }: VersionsTabProps) {
  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Version History"
        description="Review previous drafts of this agent and compare changes between versions."
      >
        <AgentVersions agent={item} />
      </DetailSectionCard>
    </div>
  );
}
