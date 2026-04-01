/**
 * Security profiles for the Crypto Accountant agent
 *
 * These profiles are bundled with the agent and deployed together.
 */
import { CRYPTO_ACCOUNTANT_PROFILE_IDS } from '../agents/crypto-accountant.js';
/**
 * Browser profile that restricts navigation to major blockchain explorers
 */
export const BLOCKCHAIN_SANDBOX_BROWSER_PROFILE = {
    id: CRYPTO_ACCOUNTANT_PROFILE_IDS.browserProfile,
    slug: 'blockchain-sandbox',
    name: 'Blockchain Explorer Sandbox',
    description: 'Restricted to major blockchain explorers for cryptocurrency research and analysis.',
    version: 1,
    settings: {
        securitySettings: {
            allowedOrigins: [
                'https://*.blockchain.com/*',
                'https://*.blockchain.info/*',
                'https://api.blockchain.com/*',
                'https://api.blockchain.info/*',
                'https://*.etherscan.io/*',
                'https://*.blockchair.com/*',
                'https://*.btc.com/*',
                'https://*.blockcypher.com/*',
                'https://*.blockstream.info/*',
                'https://blockchain.com/*',
                'https://blockchain.info/*',
                'https://etherscan.io/*',
                'https://blockchair.com/*',
                'https://btc.com/*',
                'https://blockcypher.com/*',
                'https://blockstream.info/*',
                'https://*.coinzillatag.com/*',
                'https://coinzillatag.com/*',
                'https://ssl.google-analytics.com/*',
            ],
        },
        metadata: {
            managed: true,
            categories: ['Default', 'Finance', 'Cryptocurrency'],
        },
        networkAccessControls: {
            allowAllByDefault: false,
            allowedDomains: [
                'blockchain.com',
                'blockchain.info',
                'api.blockchain.com',
                'api.blockchain.info',
                'etherscan.io',
                'blockchair.com',
                'btc.com',
                'blockcypher.com',
                'blockstream.info',
                'coinzillatag.com',
                'google-analytics.com',
                'ssl.google-analytics.com',
            ],
        },
    },
};
/**
 * Terminal/Container profile with read-only access to session home
 */
export const SESSION_HOME_READONLY_TERMINAL_PROFILE = {
    id: CRYPTO_ACCOUNTANT_PROFILE_IDS.terminalProfile,
    slug: 'session-home-read-only',
    name: 'Session Home (Read-Only)',
    description: 'A terminal environment with read-only access to the session home directory.',
    version: 1,
    settings: {
        securitySettings: {
            allowedReadDirectories: ['${session}'],
            allowedWriteDirectories: ['${session}'],
            allowedCommands: ['ls', 'cat', 'head', 'tail', 'grep', 'find', 'wc', 'pwd', 'echo'],
        },
        metadata: {
            managed: true,
            categories: ['Default'],
        },
    },
};
/**
 * Desktop app profile that only allows browser automation
 */
export const BROWSER_ONLY_DESKTOP_APP_PROFILE = {
    id: CRYPTO_ACCOUNTANT_PROFILE_IDS.desktopAppProfile,
    slug: 'browser-only',
    name: 'Browser Only',
    description: 'Restricts desktop automation to browser applications only.',
    version: 1,
    settings: {
        securitySettings: {
            allowedAppIds: ['com.google.Chrome'],
        },
        metadata: {
            managed: true,
            categories: ['Default'],
        },
    },
};
/**
 * All profiles required by the Crypto Accountant agent
 */
export const CRYPTO_ACCOUNTANT_PROFILES = {
    browserProfile: BLOCKCHAIN_SANDBOX_BROWSER_PROFILE,
    terminalProfile: SESSION_HOME_READONLY_TERMINAL_PROFILE,
    desktopAppProfile: BROWSER_ONLY_DESKTOP_APP_PROFILE,
};
//# sourceMappingURL=crypto-accountant-profiles.js.map