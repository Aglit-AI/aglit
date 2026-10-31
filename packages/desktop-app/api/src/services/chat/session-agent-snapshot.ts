import * as path from 'path';

import type { AgentConfig } from '@aglit-ai/types';

import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';

export const SESSION_AGENT_FILENAME = 'agent.json';

export const getSessionAgentFilePath = (sessionPath: string): string =>
  path.join(sessionPath, SESSION_AGENT_FILENAME);

export const persistSessionAgentSnapshot = async (
  sessionPath: string,
  agentConfig: AgentConfig
): Promise<string> => {
  const agentFilePath = getSessionAgentFilePath(sessionPath);
  await writeSessionConfigFile(agentFilePath, agentConfig as unknown as Record<string, unknown>);
  return agentFilePath;
};
