import type { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { managementComponents } from '../../../../shared-ui/src/management/index';

type Team = components['schemas']['TeamManagementTeam'];
type Management = ReturnType<typeof managementComponents>;
export type TeamMount = (host: HTMLElement, team: Team, signal: AbortSignal) => void;
/** A pending owner change shown inline after "Owner: X", with its Accept/Reject (or Cancel) buttons. */
export type TeamOwnershipPrompt = { text: string; actions: { label: string; primary?: boolean; run: () => Promise<void> }[] };

/** What the Teams dialog lends to the team edition's people sections. */
export type TeamPeopleContext = {
  el: Management['element'];
  append: Management['append'];
  confirm: Management['confirmDialog'];
  statusBadge: Management['statusBadge'];
  dialogFrame: Management['dialogFrame'];
  dialogActions: Management['dialogActions'];
  scope: Document | ShadowRoot;
  message: Element;
  action: (label: string, run: () => Promise<void>) => HTMLButtonElement;
  request: (body?: unknown, route?: string) => Promise<unknown>;
  access: ReturnType<typeof createTeamAccessClient>;
  /** Reloads Teams and returns the team that is open. */
  load: () => Promise<Team | undefined>;
  current: () => boolean;
  isConfirmIdentityRequired: (error: unknown) => boolean;
  confirmButton: () => HTMLButtonElement;
  /** Returns to the list of teams. */
  close: () => Promise<void>;
};
export type TeamPeopleCard = {
  controls: HTMLElement;
  table: HTMLElement;
  empty: HTMLElement;
  rows: { node: HTMLElement; text: string }[];
};
/** People, roles, squads and ownership. The implementation is commercial and lives in ee/packages/team-ui. */
export type TeamPeopleUi = {
  ownershipPrompt: (context: TeamPeopleContext, team: Team) => TeamOwnershipPrompt | undefined;
  squads: (context: TeamPeopleContext, team: Team) => TeamMount;
  members: (context: TeamPeopleContext, team: Team, snapshot: components['schemas']['TeamManagementSnapshot'],
    search: HTMLInputElement) => { section: HTMLElement; card: TeamPeopleCard };
  leaveButton: (context: TeamPeopleContext, team: Team) => HTMLButtonElement | undefined;
};
