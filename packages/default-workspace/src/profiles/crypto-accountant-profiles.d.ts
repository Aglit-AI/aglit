/**
 * Security profiles for the Crypto Accountant agent
 *
 * These profiles are bundled with the agent and deployed together.
 */
/**
 * Browser profile that restricts navigation to major blockchain explorers
 */
export declare const BLOCKCHAIN_SANDBOX_BROWSER_PROFILE: {
    id: "browser-profile-blockchain-sandbox";
    slug: string;
    name: string;
    description: string;
    version: number;
    settings: {
        securitySettings: {
            allowedOrigins: string[];
        };
        metadata: {
            managed: boolean;
            categories: string[];
        };
        networkAccessControls: {
            allowAllByDefault: boolean;
            allowedDomains: string[];
        };
    };
};
/**
 * Terminal/Container profile with read-only access to session home
 */
export declare const SESSION_HOME_READONLY_TERMINAL_PROFILE: {
    id: "terminal-profile-session-home-readonly";
    slug: string;
    name: string;
    description: string;
    version: number;
    settings: {
        securitySettings: {
            allowedReadDirectories: string[];
            allowedWriteDirectories: string[];
            allowedCommands: string[];
        };
        metadata: {
            managed: boolean;
            categories: string[];
        };
    };
};
/**
 * Desktop app profile that only allows browser automation
 */
export declare const BROWSER_ONLY_DESKTOP_APP_PROFILE: {
    id: "desktop-app-profile-browser-only";
    slug: string;
    name: string;
    description: string;
    version: number;
    settings: {
        securitySettings: {
            allowedAppIds: string[];
        };
        metadata: {
            managed: boolean;
            categories: string[];
        };
    };
};
/**
 * All profiles required by the Crypto Accountant agent
 */
export declare const CRYPTO_ACCOUNTANT_PROFILES: {
    browserProfile: {
        id: "browser-profile-blockchain-sandbox";
        slug: string;
        name: string;
        description: string;
        version: number;
        settings: {
            securitySettings: {
                allowedOrigins: string[];
            };
            metadata: {
                managed: boolean;
                categories: string[];
            };
            networkAccessControls: {
                allowAllByDefault: boolean;
                allowedDomains: string[];
            };
        };
    };
    terminalProfile: {
        id: "terminal-profile-session-home-readonly";
        slug: string;
        name: string;
        description: string;
        version: number;
        settings: {
            securitySettings: {
                allowedReadDirectories: string[];
                allowedWriteDirectories: string[];
                allowedCommands: string[];
            };
            metadata: {
                managed: boolean;
                categories: string[];
            };
        };
    };
    desktopAppProfile: {
        id: "desktop-app-profile-browser-only";
        slug: string;
        name: string;
        description: string;
        version: number;
        settings: {
            securitySettings: {
                allowedAppIds: string[];
            };
            metadata: {
                managed: boolean;
                categories: string[];
            };
        };
    };
};
