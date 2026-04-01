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
import * as fs from 'node:fs';
import * as path from 'node:path';
/**
 * Serialize a record, converting dates to ISO strings
 */
export function serializeRecord(record) {
    if (record === null || record === undefined) {
        return record;
    }
    if (record instanceof Date) {
        // Handle invalid dates gracefully - return undefined instead of throwing
        if (Number.isNaN(record.getTime())) {
            return undefined;
        }
        return record.toISOString();
    }
    if (Array.isArray(record)) {
        return record.map(item => serializeRecord(item));
    }
    if (typeof record === 'object') {
        const entries = Object.entries(record).map(([key, value]) => [
            key,
            serializeRecord(value),
        ]);
        return Object.fromEntries(entries);
    }
    return record;
}
/**
 * Generate a normalized filename for an archive
 */
export function generateArchiveFilename(name, timestamp, suffix = 'agent') {
    const normalizedName = name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    const normalizedTimestamp = timestamp.replace(/[:.]/g, '-');
    return `${normalizedName}-${suffix}-${normalizedTimestamp}.zip`;
}
function resolveBundledToolDirectories(customTools) {
    const seen = new Set();
    const resolved = [];
    for (const entry of customTools) {
        const rawToolPath = entry?.storage?.toolPath;
        if (typeof rawToolPath !== 'string') {
            continue;
        }
        const normalizedPath = rawToolPath
            .trim()
            .replace(/\\/g, '/')
            .replace(/^default-workspace\//, '')
            .replace(/^\/+|\/+$/g, '');
        if (!normalizedPath || seen.has(normalizedPath)) {
            continue;
        }
        seen.add(normalizedPath);
        resolved.push(normalizedPath);
    }
    return resolved;
}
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
export function buildSingleAgentArchive(input) {
    const { agent, browserProfiles = [], terminalProfiles = [], desktopAppProfiles = [], customTools = [], scenarios = [], } = input;
    const now = new Date().toISOString();
    const metadata = {
        generatedAt: now,
        agentId: agent.id,
        agentName: agent.name ?? agent.id,
        counts: {
            agents: 1,
            browserProfiles: browserProfiles.length,
            terminalProfiles: terminalProfiles.length,
            desktopAppProfiles: desktopAppProfiles.length,
            customTools: customTools.length,
            toolDirectoriesIncluded: false,
            scenarios: scenarios.length,
            scenarioDirectoriesIncluded: false,
        },
    };
    const zip = input.zip ?? new AdmZip();
    // Helper to write JSON to zip
    const writeJson = (entryName, value) => {
        zip.addFile(entryName, Buffer.from(JSON.stringify(value, null, 2), 'utf8'));
    };
    writeJson('defaults/metadata.json', metadata);
    writeJson('defaults/agents/user-agents.json', [serializeRecord(agent)]);
    writeJson('defaults/browsers/browser-profiles.json', serializeRecord(browserProfiles));
    writeJson('defaults/terminals/terminal-profiles.json', serializeRecord(terminalProfiles));
    writeJson('defaults/desktop-apps/desktop-app-profiles.json', serializeRecord(desktopAppProfiles));
    writeJson('defaults/tools/custom-tools.json', serializeRecord(customTools));
    const filename = generateArchiveFilename(agent.name ?? agent.id, now);
    return {
        buffer: zip.toBuffer(),
        filename,
        metadata,
        uploadedAt: now,
    };
}
/**
 * Build a ZIP archive containing all defaults (multiple agents)
 */
export function buildDefaultsArchive(input) {
    const { agents, browserProfiles, terminalProfiles, customTools } = input;
    const now = new Date().toISOString();
    const metadata = {
        generatedAt: now,
        counts: {
            agents: agents.length,
            browserProfiles: browserProfiles.length,
            terminalProfiles: terminalProfiles.length,
            customTools: customTools.length,
            toolDirectoriesIncluded: false,
            scenarios: 0,
            scenarioDirectoriesIncluded: false,
        },
    };
    const zip = new AdmZip();
    // Helper to write JSON to zip
    const writeJson = (entryName, value) => {
        zip.addFile(entryName, Buffer.from(JSON.stringify(value, null, 2), 'utf8'));
    };
    writeJson('defaults/metadata.json', metadata);
    writeJson('defaults/agents/user-agents.json', serializeRecord(agents));
    writeJson('defaults/browsers/browser-profiles.json', serializeRecord(browserProfiles));
    writeJson('defaults/terminals/terminal-profiles.json', serializeRecord(terminalProfiles));
    writeJson('defaults/tools/custom-tools.json', serializeRecord(customTools));
    const filename = generateArchiveFilename('aglit-defaults', now, '');
    return {
        buffer: zip.toBuffer(),
        filename: filename.replace('--', '-'), // Fix double dash from empty suffix
        metadata,
        uploadedAt: now,
    };
}
/**
 * Update metadata in an existing zip to mark tool directories as included
 */
export function updateArchiveMetadata(zip, metadata) {
    zip.updateFile('defaults/metadata.json', Buffer.from(JSON.stringify(metadata, null, 2), 'utf8'));
}
/**
 * Build a ZIP archive for a default workspace agent (with bundled profiles)
 *
 * This is a convenience wrapper for default workspace agents that have their
 * profiles defined alongside the agent configuration.
 *
 * @param workspaceAgent - The default workspace agent definition
 * @param toolsDir - Optional directory containing tool scripts (e.g., main.sh files)
 */
export function buildAgentArchive(workspaceAgent, toolsDir, scenariosDir) {
    const { agent, profiles, customTools = [], scenarios = [] } = workspaceAgent;
    const zip = new AdmZip();
    const archive = buildSingleAgentArchive({
        agent,
        browserProfiles: profiles.browserProfile ? [profiles.browserProfile] : [],
        terminalProfiles: profiles.terminalProfile ? [profiles.terminalProfile] : [],
        desktopAppProfiles: profiles.desktopAppProfile ? [profiles.desktopAppProfile] : [],
        customTools,
        scenarios,
        zip,
    });
    // Add scenario manifest if provided
    if (scenarios && scenarios.length > 0) {
        zip.addFile('defaults/scenarios/manifest.json', Buffer.from(JSON.stringify(serializeRecord(scenarios), null, 2), 'utf8'));
    }
    // Add tool directories if provided
    if (toolsDir) {
        if (fs.existsSync(toolsDir)) {
            const toolDirs = resolveBundledToolDirectories(customTools);
            let addedToolDirs = 0;
            for (const toolDir of toolDirs) {
                const toolPath = path.join(toolsDir, toolDir);
                if (!fs.existsSync(toolPath) || !fs.statSync(toolPath).isDirectory()) {
                    continue;
                }
                zip.addLocalFolder(toolPath, `defaults/tools/directories/default-workspace/${toolDir}`);
                addedToolDirs += 1;
            }
            if (addedToolDirs > 0) {
                archive.metadata.counts.toolDirectoriesIncluded = true;
                updateArchiveMetadata(zip, archive.metadata);
            }
        }
    }
    // Add scenarios if provided
    if (scenariosDir && fs.existsSync(scenariosDir)) {
        const scenarioDirs = fs
            .readdirSync(scenariosDir)
            .filter(name => {
            const fullPath = path.join(scenariosDir, name);
            return fs.statSync(fullPath).isDirectory() && !name.startsWith('.');
        })
            .map(name => ({ id: name, fullPath: path.join(scenariosDir, name) }));
        for (const scenario of scenarioDirs) {
            zip.addLocalFolder(scenario.fullPath, `defaults/scenarios/directories/${scenario.id}`);
        }
        if (scenarioDirs.length > 0) {
            archive.metadata.counts.scenarioDirectoriesIncluded = true;
            updateArchiveMetadata(zip, archive.metadata);
        }
    }
    return {
        ...archive,
        buffer: zip.toBuffer(),
    };
}
/**
 * Extract publishable agent info from a default workspace agent
 *
 * This creates the JSON metadata that will be displayed on the web page
 * and stored separately from the ZIP archive.
 */
export function extractPublishableInfo(workspaceAgent, ownerId) {
    const { agent, profiles } = workspaceAgent;
    const now = new Date().toISOString();
    return {
        agentId: agent.id,
        name: agent.name ?? agent.id,
        shortDescription: agent.shortDescription,
        systemPrompt: agent.systemPrompt,
        toolIds: agent.toolIds ?? [],
        examplePhrases: agent.examplePhrases?.map(phrase => typeof phrase === 'string' ? { phrase } : { phrase: phrase.phrase }) ?? [],
        categories: agent.categories ?? [],
        securityConfig: agent.securityConfig
            ? {
                browserProfileId: agent.securityConfig.browserProfileId,
                terminalProfileId: agent.securityConfig.terminalProfileId,
                desktopAppProfileId: agent.securityConfig.desktopAppProfileId,
            }
            : undefined,
        browserProfile: profiles.browserProfile
            ? {
                name: profiles.browserProfile.name ?? 'Browser Profile',
                description: profiles.browserProfile.description,
                allowedOrigins: profiles.browserProfile.settings?.securitySettings?.allowedOrigins,
            }
            : undefined,
        terminalProfile: profiles.terminalProfile
            ? {
                name: profiles.terminalProfile.name ?? 'Terminal Profile',
                description: profiles.terminalProfile.description,
                allowedCommands: profiles.terminalProfile.settings?.securitySettings?.allowedCommands,
                allowedReadDirectories: profiles.terminalProfile.settings?.securitySettings?.allowedReadDirectories,
                allowedWriteDirectories: profiles.terminalProfile.settings?.securitySettings?.allowedWriteDirectories,
            }
            : undefined,
        desktopAppProfile: profiles.desktopAppProfile
            ? {
                name: profiles.desktopAppProfile.name ?? 'Desktop App Profile',
                description: profiles.desktopAppProfile.description,
                allowedAppIds: profiles.desktopAppProfile.settings?.securitySettings?.allowedAppIds,
            }
            : undefined,
        uploadedAt: now,
        ownerId,
        platform: process.platform,
    };
}
//# sourceMappingURL=archive-builder.js.map