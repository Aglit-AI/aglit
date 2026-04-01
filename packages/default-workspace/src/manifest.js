import { DEFAULT_BROWSER_PROFILE_IDS, MANAGED_BROWSER_PROFILE_DEFINITIONS } from '@aglit-ai/types';
import { CRYPTO_ACCOUNTANT_AGENT, CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT, } from './agents/crypto-accountant.js';
import { GIZMO_AGENT } from './agents/gizmo.js';
import { MYRA_PERSONALIZATION_AGENT, MYRA_PERSONALIZATION_PROFILES, } from './agents/myra-personalization.js';
import { ROOT_AGENT, ROOT_AGENT_ID, ROOT_AGENT_PROFILES } from './agents/root-agent.js';
import { DEFAULT_WORKSPACE_TASKS } from './tasks/index.js';
import { CRYPTO_ACCOUNTANT_PROFILES } from './profiles/crypto-accountant-profiles.js';
import { CRYPTO_ACCOUNTANT_CUSTOM_TOOLS } from './tools/crypto-accountant-tools.js';
import { MYRA_CUSTOM_TOOLS } from './tools/myra-tools.js';
import { ROOT_AGENT_CUSTOM_TOOLS } from './tools/root-agent-tools.js';
const resolveManagedBrowserProfile = (id) => {
    const found = MANAGED_BROWSER_PROFILE_DEFINITIONS.find(profile => profile.id === id);
    if (!found) {
        throw new Error(`Missing required managed browser profile: ${id}`);
    }
    return found;
};
const dedupeById = (entries) => {
    const seen = new Set();
    const deduped = [];
    for (const entry of entries) {
        if (!entry?.id || seen.has(entry.id)) {
            continue;
        }
        seen.add(entry.id);
        deduped.push(entry);
    }
    return deduped;
};
export const DEFAULT_WORKSPACE_PACKAGE = {
    slug: 'default-workspace',
    displayName: 'Default Workspace',
    companyId: 'aglit.ai',
    companyName: 'Aglit AI',
    companyLogoUrl: 'assets/company-logo.png',
    primaryAssistantAgentId: ROOT_AGENT_ID,
    primaryAssistantName: ROOT_AGENT.name,
    primaryAssistantShortDescription: ROOT_AGENT.shortDescription,
    primaryAssistantExamplePhrases: ROOT_AGENT.examplePhrases
        ?.map(example => example.phrase)
        .filter((phrase) => typeof phrase === 'string' && phrase.trim().length > 0),
    resources: {
        agents: [
            ROOT_AGENT,
            GIZMO_AGENT,
            MYRA_PERSONALIZATION_AGENT,
            CRYPTO_ACCOUNTANT_AGENT,
            CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT,
        ],
        tasks: DEFAULT_WORKSPACE_TASKS,
        customTools: [
            ...ROOT_AGENT_CUSTOM_TOOLS,
            ...CRYPTO_ACCOUNTANT_CUSTOM_TOOLS,
            ...MYRA_CUSTOM_TOOLS,
        ],
        widgets: [],
        skills: [],
        browserProfiles: dedupeById([
            resolveManagedBrowserProfile(DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX),
            ROOT_AGENT_PROFILES.browserProfile,
            MYRA_PERSONALIZATION_PROFILES.browserProfile,
            CRYPTO_ACCOUNTANT_PROFILES.browserProfile,
        ]),
        containerProfiles: dedupeById([
            ROOT_AGENT_PROFILES.terminalProfile,
            MYRA_PERSONALIZATION_PROFILES.terminalProfile,
            CRYPTO_ACCOUNTANT_PROFILES.terminalProfile,
        ]),
        desktopAppProfiles: dedupeById([
            ROOT_AGENT_PROFILES.desktopAppProfile,
            MYRA_PERSONALIZATION_PROFILES.desktopAppProfile,
            CRYPTO_ACCOUNTANT_PROFILES.desktopAppProfile,
        ]),
    },
};
//# sourceMappingURL=manifest.js.map