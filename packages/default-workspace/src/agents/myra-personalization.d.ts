import type { AgentConfig } from '@aglit-ai/types';
export declare const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export declare const MYRA_LINKED_GLOBAL_SKILL_IDS: readonly [];
export declare const MYRA_PERSONALIZATION_AGENT: AgentConfig;
export declare const MYRA_PERSONALIZATION_PROFILES: {
  browserProfile: {
    id:
      | import('@aglit-ai/types').DefaultBrowserProfileId
      | import('@aglit-ai/types').DefaultTerminalProfileId
      | import('@aglit-ai/types').DefaultDesktopAppProfileId;
    name: string;
    description: string;
    version: number;
    settings: {
      securitySettings: any;
    };
  };
  terminalProfile: {
    id:
      | import('@aglit-ai/types').DefaultBrowserProfileId
      | import('@aglit-ai/types').DefaultTerminalProfileId
      | import('@aglit-ai/types').DefaultDesktopAppProfileId;
    name: string;
    description: string;
    version: number;
    settings: {
      securitySettings: any;
    };
  };
  desktopAppProfile: {
    id:
      | import('@aglit-ai/types').DefaultBrowserProfileId
      | import('@aglit-ai/types').DefaultTerminalProfileId
      | import('@aglit-ai/types').DefaultDesktopAppProfileId;
    name: string;
    description: string;
    version: number;
    settings: {
      securitySettings: any;
    };
  };
};
