type VercelAction =
  | 'open'
  | 'new_project'
  | 'view_projects'
  | 'view_project'
  | 'view_deployments'
  | 'view_domains';

type VercelInputLike = {
  action: VercelAction;
  team?: string;
  projectName?: string;
};

const requireTeam = (team: string | undefined): string => {
  if (!team) throw new Error('team is required for this action.');
  return team;
};

export const resolveTargetUrl = (input: VercelInputLike, baseUrl: string): string => {
  if (input.action === 'open' || input.action === 'view_projects') return `${baseUrl}/dashboard`;
  if (input.action === 'new_project') return `${baseUrl}/new`;
  if (input.action === 'view_domains')
    return `${baseUrl}/${encodeURIComponent(requireTeam(input.team))}/~/domains`;
  if (!input.projectName) throw new Error(`projectName is required for ${input.action} action.`);
  const team = encodeURIComponent(requireTeam(input.team));
  const project = encodeURIComponent(input.projectName);
  if (input.action === 'view_project') return `${baseUrl}/${team}/${project}`;
  return `${baseUrl}/${team}/${project}/deployments`;
};
