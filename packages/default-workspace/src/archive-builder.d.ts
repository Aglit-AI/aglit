/**
 * Agent Archive Builder
 *
 * Creates ZIP archives in the format expected by the public API for agent uploads.
 * The archive format matches what desktop-app's agent-sync-service produces.
 *
 * This module provides both high-level functions for default workspace agents and
 * low-level utilities that can be used by the desktop app for dynamic archives.
 */
import AdmZip from 'adm-zip';
import type { AgentConfig, PublishableAgentInfo } from '@aglit-ai/types';
import type { DefaultWorkspaceAgent } from './index.js';
export interface AgentArchiveMetadata {
    generatedAt: string;
    agentId?: string;
    agentName?: string;
    counts: {
        agents: number;
        browserProfiles: number;
        terminalProfiles: number;
        desktopAppProfiles?: number;
        customTools: number;
        toolDirectoriesIncluded: boolean;
        scenarios?: number;
        scenarioDirectoriesIncluded?: boolean;
    };
}
export interface AgentArchive {
    buffer: Buffer;
    filename: string;
    metadata: AgentArchiveMetadata;
    uploadedAt: string;
}
/**
 * Input data for building an agent archive
 */
export interface AgentArchiveInput {
    /** The agent configuration */
    agent: AgentConfig;
    /** Browser profiles to include */
    browserProfiles?: unknown[];
    /** Terminal profiles to include */
    terminalProfiles?: unknown[];
    /** Desktop app profiles to include */
    desktopAppProfiles?: unknown[];
    /** Custom tools metadata to include */
    customTools?: unknown[];
    /** Agent scenarios to include */
    scenarios?: unknown[];
    /** Optional AdmZip instance to add tool directories to */
    zip?: AdmZip;
}
/**
 * Input data for building a defaults archive (all agents)
 */
export interface DefaultsArchiveInput {
    /** All agents to include */
    agents: unknown[];
    /** All browser profiles to include */
    browserProfiles: unknown[];
    /** All terminal profiles to include */
    terminalProfiles: unknown[];
    /** All custom tools to include */
    customTools: unknown[];
}
/**
 * Serialize a record, converting dates to ISO strings
 */
export declare function serializeRecord<T>(record: T): T;
/**
 * Generate a normalized filename for an archive
 */
export declare function generateArchiveFilename(name: string, timestamp: string, suffix?: string): string;
/**
 * Build a ZIP archive for a single agent
 *
 * Archive structure:
 * - defaults/metadata.json
 * - defaults/agents/user-agents.json
 * - defaults/browsers/browser-profiles.json
 * - defaults/terminals/terminal-profiles.json
 * - defaults/desktop-apps/desktop-app-profiles.json (optional)
 * - defaults/tools/custom-tools.json
 * - defaults/tools/directories/ (if custom tools have files)
 */
export declare function buildSingleAgentArchive(input: AgentArchiveInput): AgentArchive;
/**
 * Build a ZIP archive containing all defaults (multiple agents)
 */
export declare function buildDefaultsArchive(input: DefaultsArchiveInput): AgentArchive;
/**
 * Update metadata in an existing zip to mark tool directories as included
 */
export declare function updateArchiveMetadata(zip: AdmZip, metadata: AgentArchiveMetadata): void;
/**
 * Build a ZIP archive for a default workspace agent (with bundled profiles)
 *
 * This is a convenience wrapper for default workspace agents that have their
 * profiles defined alongside the agent configuration.
 *
 * @param workspaceAgent - The default workspace agent definition
 * @param toolsDir - Optional directory containing tool scripts (e.g., main.sh files)
 */
export declare function buildAgentArchive(workspaceAgent: DefaultWorkspaceAgent, toolsDir?: string, scenariosDir?: string): AgentArchive;
/**
 * Extract publishable agent info from a default workspace agent
 *
 * This creates the JSON metadata that will be displayed on the web page
 * and stored separately from the ZIP archive.
 */
export declare function extractPublishableInfo(workspaceAgent: DefaultWorkspaceAgent, ownerId: string): PublishableAgentInfo;
