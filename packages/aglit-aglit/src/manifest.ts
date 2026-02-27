import type { AglitRepoPackageManifest } from '@aglit-ai/template-aglit';
import { AGLIT_MARKETING_VIDEO_AGENT } from './agents/marketing-video-agent';
import { AGLIT_REDDIT_MODERATION_AGENT } from './agents/reddit-moderation-agent';
import { AGLIT_AGLIT_CONVENTIONS } from './conventions/aglit-conventions';
import {
  AGLIT_BROWSER_PROFILES,
  AGLIT_CONTAINER_PROFILES,
  AGLIT_DESKTOP_APP_PROFILES,
} from './profiles/aglit-profiles';
import { AGLIT_TASKS } from './tasks/aglit-tasks';
import { AGLIT_CUSTOM_TOOLS } from './tools/aglit-custom-tools';

export const AGLIT_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  slug: 'aglit-aglit',
  displayName: 'Aglit Internal Package',
  conventions: AGLIT_AGLIT_CONVENTIONS,
  resources: {
    agents: [AGLIT_MARKETING_VIDEO_AGENT, AGLIT_REDDIT_MODERATION_AGENT],
    tasks: AGLIT_TASKS,
    customTools: AGLIT_CUSTOM_TOOLS,
    browserProfiles: AGLIT_BROWSER_PROFILES,
    containerProfiles: AGLIT_CONTAINER_PROFILES,
    desktopAppProfiles: AGLIT_DESKTOP_APP_PROFILES,
  },
};
