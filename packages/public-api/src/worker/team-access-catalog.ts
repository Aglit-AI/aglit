import { parseWorkspaceConfiguration } from '@aglit-ai/types/workspace-configuration';
import workspace from '../../../pipeline-app/workspaces/aglit/src/workspace.json';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { buildTeamAccessCatalog } from './team-access-catalog-shared';
export type { TeamDefinition } from './team-access-catalog-shared';

/** Trusted deployment metadata seeds once; request claims never seed admins. */
export const TEAM_ACCESS_CATALOG = buildTeamAccessCatalog([parseWorkspaceConfiguration(workspace)], registry);
export const teamDefinition = (teamId: string) =>
  TEAM_ACCESS_CATALOG.find(team => team.teamId === teamId);
export const teamForDevice = (deviceId: string) =>
  TEAM_ACCESS_CATALOG.find(team => team.deviceIds.includes(deviceId));
