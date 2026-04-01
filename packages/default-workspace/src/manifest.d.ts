export declare const DEFAULT_WORKSPACE_PACKAGE: {
    slug: string;
    displayName: string;
    companyId: string;
    companyName: string;
    companyLogoUrl: string;
    primaryAssistantAgentId: string;
    primaryAssistantName: string | undefined;
    primaryAssistantShortDescription: string | undefined;
    primaryAssistantExamplePhrases: string[] | undefined;
    resources: {
        agents: import("@aglit-ai/types").AgentConfig[];
        tasks: ({
            id: string;
            runMode: "on_demand";
            task: {
                name: string;
                description: string;
                source: string;
                categories: string[];
                isSystemTask: boolean;
                systemTaskKey: string;
                status: "active";
                trigger: never[];
                sequence: {
                    tool: {
                        id: string;
                        type: "call-tool";
                        label: string;
                        description: string;
                        config: {
                            toolId: string;
                            arguments: {
                                action: string;
                                agent_id: string;
                                message: string;
                                create_session_id: string;
                                await_response: boolean;
                            };
                            metadata: {
                                taskExecution: {
                                    openWindowedChat: boolean;
                                    autoApproveTools: boolean;
                                };
                                personalizationRefresh: {
                                    agentId: string;
                                    mode: string;
                                };
                            };
                        };
                    };
                };
            };
        } | {
            id: string;
            runMode: "scheduled";
            task: {
                name: string;
                description: string;
                source: string;
                categories: string[];
                isSystemTask: boolean;
                systemTaskKey: string;
                status: "active";
                trigger: {
                    type: "time";
                    frequency: "daily";
                    startDate: string;
                    timeOfDay: string;
                    timezone: string;
                }[];
                sequence: {
                    tool: {
                        id: string;
                        type: "call-tool";
                        label: string;
                        description: string;
                        config: {
                            toolId: string;
                            arguments: {
                                action: string;
                                agent_id: string;
                                message: string;
                                create_session_id: string;
                                await_response: boolean;
                            };
                            metadata: {
                                taskExecution: {
                                    openWindowedChat: boolean;
                                    autoApproveTools: boolean;
                                };
                                personalizationRefresh: {
                                    agentId: string;
                                    mode: string;
                                };
                            };
                        };
                    };
                };
            };
        })[];
        customTools: import("./tools/crypto-accountant-tools.js").CustomToolRecord[];
        widgets: never[];
        skills: never[];
        browserProfiles: (import("@aglit-ai/types").ManagedBrowserProfileDefinition | {
            id: import("@aglit-ai/types").DefaultBrowserProfileId | import("@aglit-ai/types").DefaultTerminalProfileId | import("@aglit-ai/types").DefaultDesktopAppProfileId;
            name: string;
            description: string;
            version: number;
            settings: {
                securitySettings: any;
            };
        } | {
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
        })[];
        containerProfiles: ({
            id: import("@aglit-ai/types").DefaultBrowserProfileId | import("@aglit-ai/types").DefaultTerminalProfileId | import("@aglit-ai/types").DefaultDesktopAppProfileId;
            name: string;
            description: string;
            version: number;
            settings: {
                securitySettings: any;
            };
        } | {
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
        })[];
        desktopAppProfiles: {
            id: import("@aglit-ai/types").DefaultBrowserProfileId | import("@aglit-ai/types").DefaultTerminalProfileId | import("@aglit-ai/types").DefaultDesktopAppProfileId;
            name: string;
            description: string;
            version: number;
            settings: {
                securitySettings: any;
            };
        }[];
    };
};
