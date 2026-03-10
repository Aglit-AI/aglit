import type { VercelToolOutput } from '../shared/action-tool-types';

type DeployToVercel = () => Promise<{
  terminalWindowId?: string;
  deployOutput?: string;
  deployUrl?: string;
  exitCode?: number;
}>;

export const runDeployAction = async (
  deployToVercel: DeployToVercel,
  action: string,
  team: string | undefined,
  projectName: string | undefined
): Promise<VercelToolOutput> => {
  const deploy = await deployToVercel();
  return {
    success: deploy.exitCode === 0 || deploy.exitCode === undefined,
    action,
    team,
    projectName,
    terminalWindowId: deploy.terminalWindowId,
    deployOutput: deploy.deployOutput,
    deployUrl: deploy.deployUrl,
    exitCode: deploy.exitCode,
    url: deploy.deployUrl,
  };
};
