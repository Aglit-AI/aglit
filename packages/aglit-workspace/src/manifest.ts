import type { AglitRepoPackageManifest } from './template-types';
import { AGLIT_AGLE_AGENT } from './agents/index';
import { AGLIT_AGLIT_CONVENTIONS } from './conventions/index';
import {
  AGLIT_BROWSER_PROFILES,
  AGLIT_CONTAINER_PROFILES,
  AGLIT_DESKTOP_APP_PROFILES,
} from './profiles/index';
import { AGLIT_TASKS } from './tasks/index';
import { AGLIT_CUSTOM_TOOLS } from './tools/index';
import { AGLIT_WIDGETS } from './widgets/index';

export const AGLIT_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
  slug: 'aglit-workspace',
  displayName: 'Aglit',
  taskIdPrefix: 'AGLE',
  companyId: 'aglit.ai',
  companyName: 'Aglit AI',
  companyLogoUrl: 'assets/company-logo.png',
  primaryAssistantAgentId: 'aglit-agle-agent',
  primaryAssistantName: 'Agle',
  primaryAssistantShortDescription: AGLIT_AGLE_AGENT.shortDescription,
  primaryAssistantExamplePhrases: AGLIT_AGLE_AGENT.examplePhrases
    ?.map(example => example.phrase)
    .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0),
  runtime: {
    defaultFocusedStreamId: 'aglit-desktop',
    startScripts: [
      {
        id: 'aglit-lean-vm',
        displayName: 'Prepare lean dev VM',
        macCommand: 'pnpm run dev:lean-vm',
        windowsCommand: 'pnpm run dev:lean-vm',
        linuxCommand: 'pnpm run dev:lean-vm',
        cwd: '~/Projects/aglit-ai',
        windowsCwd: '%USERPROFILE%\\Projects\\aglit-ai',
        runPolicy: 'once-per-session',
        ptyId: 'aglit-lean-vm',
        processId: 'aglit-lean-vm',
        description:
          'Stops stale simulator probes and idle simulators before local dev while preserving managed remote access.',
      },
      {
        id: 'aglit-local-dev',
        displayName: 'Start Aglit local dev',
        macCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 AGLIT_DEV_WITH_ELECTRON=0 AGLIT_DEV_WITH_PUBLIC_API=0 AGLIT_DEV_WATCH_WEB_APP=0 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/desktop-app run dev',
        windowsCommand:
          'cmd /c "set AGLIT_DEV_WITH_ELECTRON=0&& set AGLIT_DEV_WITH_PUBLIC_API=0&& set AGLIT_DEV_WATCH_WEB_APP=0&& pnpm --filter @aglit-ai/desktop-app run dev"',
        linuxCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 AGLIT_DEV_WITH_ELECTRON=0 AGLIT_DEV_WITH_PUBLIC_API=0 AGLIT_DEV_WATCH_WEB_APP=0 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/desktop-app run dev',
        cwd: '~/Projects/aglit-ai',
        windowsCwd: '%USERPROFILE%\\Projects\\aglit-ai',
        runPolicy: 'ensure-running',
        ptyId: 'aglit-local-dev',
        processId: 'aglit-local-dev',
        healthCheckUrl: 'http://localhost:5174',
        description:
          'Keeps desktop web assets warm without launching a second dev Electron next to the managed production app.',
      },
      {
        id: 'aglit-mobile-dev',
        displayName: 'Start mobile app dev',
        macCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 AGLIT_METRO_MAX_WORKERS=1 EXPO_NO_TELEMETRY=1 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/mobile-app run dev:metro-only',
        windowsCommand:
          'cmd /c "set AGLIT_METRO_MAX_WORKERS=2&& pnpm --filter @aglit-ai/mobile-app run dev:metro-only"',
        linuxCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 AGLIT_METRO_MAX_WORKERS=1 EXPO_NO_TELEMETRY=1 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/mobile-app run dev:metro-only',
        cwd: '~/Projects/aglit-ai',
        windowsCwd: '%USERPROFILE%\\Projects\\aglit-ai',
        runPolicy: 'manual',
        ptyId: 'aglit-mobile-dev',
        processId: 'aglit-mobile-dev',
        healthCheckUrl: 'http://localhost:8081/status',
        description:
          'Manual Metro server for physical-device mobile development. The default Agle workspace uses the installed physical iPhone app without starting Simulator or Metro.',
      },
      {
        id: 'aglit-web-dev',
        displayName: 'Start web app dev',
        macCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/web-app run dev:app:prod-proxy',
        windowsCommand: 'pnpm --filter @aglit-ai/web-app run dev:app:prod-proxy',
        linuxCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/web-app run dev:app:prod-proxy',
        cwd: '~/Projects/aglit-ai',
        windowsCwd: '%USERPROFILE%\\Projects\\aglit-ai',
        runPolicy: 'ensure-running',
        ptyId: 'aglit-web-dev',
        processId: 'aglit-web-dev',
        healthCheckUrl: 'http://localhost:6173',
      },
      {
        id: 'aglit-public-api-dev',
        displayName: 'Start public API dev',
        macCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/public-api run dev',
        windowsCommand: 'pnpm --filter @aglit-ai/public-api run dev',
        linuxCommand:
          'AGLIT_LOW_RESOURCE_ALWAYS_YIELD=1 AGLIT_LOW_RESOURCE_NICE=18 AGLIT_LOW_RESOURCE_HIGH_RUN_MS=350 AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS=3000 AGLIT_LOW_RESOURCE_EXTREME_RUN_MS=250 AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS=5000 node scripts/dev/low-resource-run.js -- pnpm --filter @aglit-ai/public-api run dev',
        cwd: '~/Projects/aglit-ai',
        windowsCwd: '%USERPROFILE%\\Projects\\aglit-ai',
        runPolicy: 'manual',
        ptyId: 'aglit-public-api-dev',
        processId: 'aglit-public-api-dev',
        healthCheckUrl: 'http://localhost:8787/health',
        description:
          'Starts the local Cloudflare public API worker only when public API development is needed.',
      },
    ],
    startStreams: [
      {
        id: 'aglit-desktop',
        displayName: 'Desktop',
        alias: 'aglit-desktop',
        type: 'desktop',
        layout: 'focused',
        appId: 'desktop',
        heartbeatIntervalMs: 30000,
      },
    ],
    resourcePolicy: {
      keepLastFrameThumbnails: true,
    },
  },
  conventions: AGLIT_AGLIT_CONVENTIONS,
  resources: {
    agents: [AGLIT_AGLE_AGENT],
    tasks: AGLIT_TASKS,
    customTools: AGLIT_CUSTOM_TOOLS,
    widgets: AGLIT_WIDGETS,
    browserProfiles: AGLIT_BROWSER_PROFILES,
    containerProfiles: AGLIT_CONTAINER_PROFILES,
    desktopAppProfiles: AGLIT_DESKTOP_APP_PROFILES,
  },
};
