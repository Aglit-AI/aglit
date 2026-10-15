export * from './content';
import type { RootRole, RootSkill } from '@aglit-ai/root-workspace';
export declare const DEMO_WORKSPACE_BASE: { slug: 'demo-workspace'; roles: { ic: RootRole; manager: RootRole }; resources: { skills: RootSkill[] } };
export declare function extendDemoIC<T extends object>(augmentation: T): T & RootRole;
export declare function extendDemoManager<T extends object>(augmentation: T): T & RootRole;
