import { MERIDIAN_AGLIT_PACKAGE } from './manifest.js';

export interface MeridianAglitExample {
  slug: string;
  displayName: string;
  agentIds: string[];
  taskIds: string[];
  customToolIds: string[];
  widgetIds: string[];
  browserProfileIds: string[];
  containerProfileIds: string[];
  desktopAppProfileIds: string[];
}

export function createMeridianAglitExample(): MeridianAglitExample {
  const { resources } = MERIDIAN_AGLIT_PACKAGE;

  return {
    slug: MERIDIAN_AGLIT_PACKAGE.slug,
    displayName: MERIDIAN_AGLIT_PACKAGE.displayName,
    agentIds: resources.agents.map(agent => agent.id),
    taskIds: resources.tasks.map(task => task.id),
    customToolIds: resources.customTools.map(tool => tool.id),
    widgetIds: Array.isArray(resources.widgets) ? resources.widgets.map(widget => widget.id) : [],
    browserProfileIds: resources.browserProfiles.map(profile => profile.id),
    containerProfileIds: resources.containerProfiles.map(profile => profile.id),
    desktopAppProfileIds: resources.desktopAppProfiles.map(profile => profile.id),
  };
}

export const MERIDIAN_AGLIT_EXAMPLE = createMeridianAglitExample();
