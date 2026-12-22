import type { Request, Response } from 'express';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { editionExtension, TEAM_FEATURES_UNAVAILABLE } from '../../../../edition-spi/index.js';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { ChatHistoryService } from '../services/chat/chat-history-service';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import type { EnrollmentTeam } from '../services/remote/remote-client-enrollment';
import type { RemoteSessionService } from '../services/remote/remote-session-service';

/**
 * What a computer does only when another person uses it. One person's own
 * computers never need any of this; the commercial team edition supplies it.
 */
export type DesktopTeamExtension = {
  /** Mirror the team's signed invite-link policy onto this computer. */
  syncTeamInviteLink(storage: FileStorageManager, deviceId: string, teamId: string,
    requestId?: string): Promise<components['schemas']['TeamInviteLinkPolicy']>;
  /** True when a member's grant is older than their latest removal. */
  enrollmentPredatesRemoval(storage: FileStorageManager, teamId: string, account: string, issuedAt: number): Promise<boolean>;
  /** End the sessions of people removed from this computer's team. */
  reconcileRemovedTeamMembers(storage: FileStorageManager, deviceId: string, sessions: RemoteSessionService,
    enrolledTeam?: EnrollmentTeam): Promise<number>;
  /** Answer a team's model request from this computer's shared accounts. False for every other request. */
  serveTeamModelPoolDispatch(req: Request, res: Response): Promise<boolean>;
  /** The folder a member who does not own this computer may start a chat in, or null. */
  memberTeamProjectDirectory(storage: FileStorageManager, employeeId: string, actorEmail: string,
    workingDirectory: unknown): Promise<string | null>;
  /** Limit a delegator or viewer to read-only tools. False when the response was already refused. */
  admitRestrictedTeamReadToolRequest(req: Request, res: Response): boolean;
  /** Simulators the owner shares with teammates. */
  simulators: {
    isAuthorizedViewer(req: RemoteAccessRequest): boolean;
    isStreamRequest(req: RemoteAccessRequest): boolean;
    isShared(device: RegisteredDeviceDescriptor, hostDeviceId: string, sharedIds: ReadonlySet<string>): boolean;
    sharedDeviceIds(profile: string): ReadonlySet<string>;
  };
  /** Add or remove another person on a chat. Returns everyone now recorded on it. */
  changeChatParticipant(chats: ChatHistoryService, change: { action: 'add' | 'remove'; employeeId: string;
    sessionId: string; email: string }): Promise<string[]>;
  /** People who share a squad with the person who started this chat. */
  loadCurrentSquadRoster(input: { sessionId: string; sessionConfig: Record<string, unknown> | null | undefined;
    userDataPath: string }): Promise<string[] | undefined>;
};

/** The team edition, or undefined in a core build. `./load` runs once when the API starts. */
export const desktopTeamExtension = () => editionExtension<DesktopTeamExtension>('desktop');

export const TEAM_UNAVAILABLE_MESSAGE = 'Team features are not included in this build.';
export const teamUnavailableBody = { error: TEAM_UNAVAILABLE_MESSAGE, code: TEAM_FEATURES_UNAVAILABLE } as const;
