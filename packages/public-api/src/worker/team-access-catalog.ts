import { AGLIT_WORKSPACE_CONFIG } from '../../../pipeline-app/workspaces/aglit/dist/src/workspace-config';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { buildTeamAccessCatalog } from './team-access-catalog-shared';
export type { TeamDefinition } from './team-access-catalog-shared';

/** Trusted deployment metadata seeds once; request claims never seed admins. */
export const TEAM_ACCESS_CATALOG = buildTeamAccessCatalog([AGLIT_WORKSPACE_CONFIG], registry);
export const teamDefinition = (teamId: string) =>
  TEAM_ACCESS_CATALOG.find(team => team.teamId === teamId);
export const teamForDevice = (deviceId: string) =>
  TEAM_ACCESS_CATALOG.find(team => team.deviceIds.includes(deviceId));
