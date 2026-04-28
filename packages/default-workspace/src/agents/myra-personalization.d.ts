import type { AgentConfig } from '@aglit-ai/types';
export declare const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export declare const MYRA_LINKED_GLOBAL_SKILL_IDS: readonly [
  'seed_custom_web_gemini',
  'seed_custom_web_grok',
  'seed_custom_web_suno',
  'seed_custom_web_linkedin',
  'seed_custom_web_facebook',
  'seed_custom_web_udio',
  'seed_custom_web_tadai',
];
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
//# sourceMappingURL=myra-personalization.d.ts.map
