export declare const ROOT_ASSISTANT_SYSTEM_PROMPT: string;
export declare const ROOT_PROMPT_INJECTION_GUIDANCE: string;
export declare const ROOT_COMMIT_GUIDANCE: string;
export declare const ROOT_TASK_CONTEXT_GUIDANCE: string;
export declare const ROOT_WORKTREE_GUIDANCE: string;
export declare const ROOT_DEVICE_RESOURCE_GUIDANCE: string;
export declare const ROOT_PR_REVIEW_GUIDANCE: string;
export declare const ROOT_MANAGER_ROLE_PROMPT: string;
export declare const ROOT_MANAGER_DELIVERY_GUIDANCE: string;
export interface RootRole { orgRole: 'ic' | 'manager'; extendedSystemPrompt: string; }
export interface RootSkill { id: string; name: string; description: string; kind: 'general'; tags: string[]; content: string; actions?: { id: string; name: string; description: string; tags: string[]; content: string }[]; employeeIds?: string[]; }
export declare const ROOT_IC_ROLE: RootRole;
export declare const ROOT_MANAGER_ROLE: RootRole;
export declare function extendRootRole<T extends object>(base: RootRole, augmentation: T): T & RootRole;
export declare function extendRootIC<T extends object>(augmentation: T): T & RootRole;
export declare function extendRootManager<T extends object>(augmentation: T): T & RootRole;
export declare const ROOT_CODING_SKILL: RootSkill & { actions: NonNullable<RootSkill['actions']> };
export declare const ROOT_MANAGER_SKILL: RootSkill;
export declare const ROOT_DEVICE_MANAGEMENT_SKILL: RootSkill;
export declare const ROOT_GENERAL_SKILLS: RootSkill[];
export declare const ROOT_WORKSPACE_BASE: { roles: { ic: RootRole; manager: RootRole }; resources: { skills: RootSkill[] } };
export declare const ROOT_AGENT_CONFIGURATION_SKILL: RootSkill;
export declare const ROOT_EMPLOYEE_EMAIL_SKILL: RootSkill;
export declare const ROOT_COMPLETION_PROOF_SKILL: RootSkill & { actions: NonNullable<RootSkill['actions']> };

export declare const ROOT_MUSIC_CREATION_SKILL: RootSkill;
export declare const ROOT_TASK_EXPERIMENT_SKILL: RootSkill;
export declare const ROOT_PRIVATE_SITES_SKILL: RootSkill;
export declare const ROOT_TASK_EXPERIMENT_GUIDANCE: string;

export interface CodeManagedRootSkill extends RootSkill {
  readOnly: true;
  createdAt: string;
  updatedAt: string;
  employeeIds: string[];
}
export declare function getCodeManagedRootSkills(employeeId?: string): CodeManagedRootSkill[];
export declare function isCodeManagedRootSkillId(id: unknown): boolean;
/** Known reserved root IDs are refreshed from code; differing bare-ID custom skills are preserved. */
export declare function withRootWorkspaceSkills<T extends { id?: string }>(custom?: readonly T[]): Array<T | RootSkill>;

export declare const ROOT_DEVICE_CONTROL_SKILL: RootSkill;

/** Public plugin skills bundled into the code-managed root catalog, with references as actions. */
export declare const ROOT_PUBLIC_SKILLS: RootSkill[];
