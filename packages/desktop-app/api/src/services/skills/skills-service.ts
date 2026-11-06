import { type AgentSkillsData, readAgentSkillsWithMetadata } from '../agent/agent-skills-storage';
import type { GlobalSkillRecord } from './global-skills-service';

export interface AgentSkillsOverview {
  stored: AgentSkillsData | null;
  globalSkills: GlobalSkillRecord[];
}

export async function getAgentSkillsOverview({
  employeeId,
}: {
  employeeId: string;
}): Promise<AgentSkillsOverview> {
  const { listGlobalSkillsForAgent } = await import('./global-skills-service');
  const [stored, globalSkills] = await Promise.all([
    readAgentSkillsWithMetadata(employeeId),
    listGlobalSkillsForAgent(employeeId),
  ]);
  return { stored, globalSkills };
}

/** Refresh mutable saved skills independently of one-time provider asset preparation. */
export async function refreshCodexAgentSkills(employeeId: string, codexSkillsDirectory: string) {
  const [{ listGlobalSkillsForAgent }, { materializeCodexAgentSkills }] = await Promise.all([
    import('./global-skills-service'),
    import('./codex-agent-skills'),
  ]);
  const [stored, globalSkills] = await Promise.all([
    readAgentSkillsWithMetadata(employeeId),
    listGlobalSkillsForAgent(employeeId),
  ]);
  return materializeCodexAgentSkills({ employeeId, stored, globalSkills, codexSkillsDirectory });
}
