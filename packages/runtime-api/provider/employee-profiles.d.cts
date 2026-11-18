export const PERSONAL_TEAM_NAME: 'Personal Team';
import type { AgentAsset, AgentConfig } from '@aglit-ai/types';
export type EmployeeProfile = {
  id: string;
  name: string;
  systemPrompt?: string;
  deletedAt?: string;
  updatedAt?: string;
};
/** Internal data store; callers must enforce their original owner and resource scope. */
export class EmployeeProfileStore<Profile extends { id: string } = EmployeeProfile> {
  constructor(storage: { read(): Promise<Profile[]>; write(profiles: Profile[]): Promise<void> });
  readonly records: ReadonlyMap<string, Profile>;
  load(): Promise<void>;
  save(profile: Profile): Promise<Profile>;
  updateMany(transform: (profile: Profile) => Profile | Promise<Profile>): Promise<void>;
  remove(id: string, fallback?: Profile): Promise<boolean>;
}

export function normalizeEmployeeAssets(assets?: AgentAsset[] | null): AgentAsset[];
export function validateEmployeeProfileConfig(profile: AgentConfig, tools: { getTool(id: string): Promise<unknown> }): Promise<{isValid:boolean;errors:string[];warnings:string[]}>;
