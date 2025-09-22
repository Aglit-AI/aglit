import React from 'react';
import { BarChart3 } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { Agent } from '../../../../stores/agentStore';
import { AgentEvaluation } from '../../../../components/agents/AgentEvaluation';

interface EvaluationTabProps {
  item: Agent;
}

export function EvaluationTab({ item }: EvaluationTabProps) {
  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <h3 className={typography.sectionHeader}>
          <BarChart3 size={20} className="text-cyan-500" />
          Agent Evaluation
        </h3>
        <p className={typography.small}>
          Test and evaluate this agent's performance and capabilities
        </p>

        <AgentEvaluation agent={item} />
      </div>
    </div>
  );
}