export const AGLIT_DEEP_LINK_SCHEME = 'aglit-ai' as const;

export type SystemDeepLinkPatternId =
  | 'open_home_page'
  | 'open_agents_page'
  | 'open_tasks_page'
  | 'open_task'
  | 'open_chat_page'
  | 'search_conversations'
  | 'open_chat_session'
  | 'open_container_profile'
  | 'open_browser_profile';

type PatternParamSpec = {
  name: string;
  required: boolean;
  description: string;
};

export interface SystemDeepLinkPatternDefinition {
  id: SystemDeepLinkPatternId;
  title: string;
  description: string;
  template: string;
  disallowsCreatingNewChat: true;
  params: PatternParamSpec[];
}

export interface SystemDeepLinkBuildResult {
  definition: SystemDeepLinkPatternDefinition;
  url: string;
  normalizedParams: Record<string, string | number | boolean>;
}

const trimString = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim();
};

const parseOptionalBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return undefined;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (
      normalized === '1' ||
      normalized === 'true' ||
      normalized === 'yes' ||
      normalized === 'on'
    ) {
      return true;
    }
    if (
      normalized === '0' ||
      normalized === 'false' ||
      normalized === 'no' ||
      normalized === 'off'
    ) {
      return false;
    }
  }
  return undefined;
};

const parseOptionalPositiveInteger = (
  value: unknown,
  { min, max }: { min: number; max: number }
): number | undefined => {
  const numeric =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  if (!Number.isFinite(numeric)) {
    return undefined;
  }
  const intValue = Math.floor(numeric);
  if (intValue < min || intValue > max) {
    return undefined;
  }
  return intValue;
};

const parseMode = (value: unknown): 'text' | 'voice' => {
  const normalized = trimString(value).toLowerCase();
  return normalized === 'voice' ? 'voice' : 'text';
};

const buildSimpleNavigateLink = ({
  view,
  scheme,
}: {
  view: 'home' | 'agents' | 'tasks' | 'chat';
  scheme: string;
}): SystemDeepLinkBuildResult => {
  const definition = patternRegistry[viewToPatternId[view]];
  return {
    definition,
    url: `${scheme}://navigate/${view}`,
    normalizedParams: { view },
  };
};

const viewToPatternId: Record<'home' | 'agents' | 'tasks' | 'chat', SystemDeepLinkPatternId> = {
  home: 'open_home_page',
  agents: 'open_agents_page',
  tasks: 'open_tasks_page',
  chat: 'open_chat_page',
};

const patternRegistry: Record<SystemDeepLinkPatternId, SystemDeepLinkPatternDefinition> = {
  open_home_page: {
    id: 'open_home_page',
    title: 'Open Home Page',
    description: 'Navigate to the Home page.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://navigate/home`,
    disallowsCreatingNewChat: true,
    params: [],
  },
  open_agents_page: {
    id: 'open_agents_page',
    title: 'Open Agents Page',
    description: 'Navigate to the Agents page.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://navigate/agents`,
    disallowsCreatingNewChat: true,
    params: [],
  },
  open_tasks_page: {
    id: 'open_tasks_page',
    title: 'Open Tasks Page',
    description: 'Navigate to the Tasks page.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://navigate/tasks`,
    disallowsCreatingNewChat: true,
    params: [],
  },
  open_task: {
    id: 'open_task',
    title: 'Open Task Details',
    description: 'Open the Tasks page and focus a specific existing task.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://tasks/{taskId}`,
    disallowsCreatingNewChat: true,
    params: [{ name: 'taskId', required: true, description: 'Existing task ID.' }],
  },
  open_chat_page: {
    id: 'open_chat_page',
    title: 'Open Chat Page',
    description: 'Navigate to the Chat page without creating a new session.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://navigate/chat`,
    disallowsCreatingNewChat: true,
    params: [],
  },
  search_conversations: {
    id: 'search_conversations',
    title: 'Search Conversations',
    description: 'Open chat history search with query parameters.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://sessions/search?q={query}&employeeId={employeeId?}&limit={limit?}`,
    disallowsCreatingNewChat: true,
    params: [
      { name: 'query', required: true, description: 'Conversation search query.' },
      { name: 'employeeId', required: false, description: 'Optional agent filter.' },
      { name: 'limit', required: false, description: 'Optional result limit (1-100).' },
    ],
  },
  open_chat_session: {
    id: 'open_chat_session',
    title: 'Open Existing Chat Session',
    description: 'Open an existing session by ID. Does not create new sessions.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://sessions/{sessionId}?employeeId={employeeId?}&mode={mode?}&skipIntroPhrase={skipIntroPhrase?}`,
    disallowsCreatingNewChat: true,
    params: [
      { name: 'sessionId', required: true, description: 'Existing session ID to open.' },
      {
        name: 'employeeId',
        required: false,
        description: 'Optional agent ID (auto-resolved if omitted).',
      },
      { name: 'mode', required: false, description: 'Optional mode: text or voice.' },
      {
        name: 'skipIntroPhrase',
        required: false,
        description: 'Optional flag to skip intro phrase when opening session.',
      },
    ],
  },
  open_container_profile: {
    id: 'open_container_profile',
    title: 'Open Container Profile',
    description: 'Navigate to the Container workspace and focus a specific profile.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://container-profiles/{containerId}`,
    disallowsCreatingNewChat: true,
    params: [{ name: 'containerId', required: true, description: 'Container profile ID.' }],
  },
  open_browser_profile: {
    id: 'open_browser_profile',
    title: 'Open Browser Profile',
    description: 'Navigate to the Browser workspace and focus a specific profile.',
    template: `${AGLIT_DEEP_LINK_SCHEME}://browser-profiles/{browserId}`,
    disallowsCreatingNewChat: true,
    params: [{ name: 'browserId', required: true, description: 'Browser profile ID.' }],
  },
};

export const listSystemDeepLinkPatterns = (): SystemDeepLinkPatternDefinition[] =>
  Object.values(patternRegistry).map(pattern => ({
    ...pattern,
    params: pattern.params.map(param => ({ ...param })),
  }));

export const isSystemDeepLinkPatternId = (value: unknown): value is SystemDeepLinkPatternId => {
  if (typeof value !== 'string') {
    return false;
  }
  return Object.prototype.hasOwnProperty.call(patternRegistry, value);
};

export const buildSystemDeepLink = ({
  patternId,
  params,
  scheme = AGLIT_DEEP_LINK_SCHEME,
}: {
  patternId: SystemDeepLinkPatternId;
  params?: Record<string, unknown>;
  scheme?: string;
}): SystemDeepLinkBuildResult => {
  const input = params ?? {};
  const normalizedScheme = trimString(scheme) || AGLIT_DEEP_LINK_SCHEME;
  if (normalizedScheme !== AGLIT_DEEP_LINK_SCHEME) {
    throw new Error(
      `Unsupported deep-link scheme '${normalizedScheme}'. Only ${AGLIT_DEEP_LINK_SCHEME}:// is allowed.`
    );
  }

  switch (patternId) {
    case 'open_home_page':
      return buildSimpleNavigateLink({ view: 'home', scheme: normalizedScheme });
    case 'open_agents_page':
      return buildSimpleNavigateLink({ view: 'agents', scheme: normalizedScheme });
    case 'open_tasks_page':
      return buildSimpleNavigateLink({ view: 'tasks', scheme: normalizedScheme });
    case 'open_task': {
      const taskId = trimString(input.taskId ?? input.task_id);
      if (!taskId) {
        throw new Error('open_task requires a non-empty taskId parameter.');
      }
      return {
        definition: patternRegistry.open_task,
        url: `${normalizedScheme}://tasks/${encodeURIComponent(taskId)}`,
        normalizedParams: { taskId },
      };
    }
    case 'open_chat_page':
      return buildSimpleNavigateLink({ view: 'chat', scheme: normalizedScheme });
    case 'search_conversations': {
      const query = trimString(input.query ?? input.q);
      if (!query) {
        throw new Error('search_conversations requires a non-empty query parameter.');
      }
      const url = new URL(`${normalizedScheme}://sessions/search`);
      url.searchParams.set('q', query);

      const employeeId = trimString(input.employeeId ?? input.employee_id);
      if (employeeId) {
        url.searchParams.set('employeeId', employeeId);
      }

      const limit = parseOptionalPositiveInteger(input.limit, { min: 1, max: 100 });
      if (typeof limit === 'number') {
        url.searchParams.set('limit', String(limit));
      }

      return {
        definition: patternRegistry.search_conversations,
        url: url.toString(),
        normalizedParams: {
          query,
          ...(employeeId ? { employeeId } : {}),
          ...(typeof limit === 'number' ? { limit } : {}),
        },
      };
    }
    case 'open_chat_session': {
      const sessionId = trimString(input.sessionId ?? input.session_id);
      if (!sessionId) {
        throw new Error('open_chat_session requires a non-empty sessionId parameter.');
      }

      const url = new URL(`${normalizedScheme}://sessions/${encodeURIComponent(sessionId)}`);
      const employeeId = trimString(input.employeeId ?? input.employee_id);
      if (employeeId) {
        url.searchParams.set('employeeId', employeeId);
      }

      const mode = parseMode(input.mode);
      if (mode) {
        url.searchParams.set('mode', mode);
      }

      const skipIntroPhrase = parseOptionalBoolean(
        input.skipIntroPhrase ?? input.skip_intro_phrase
      );
      if (skipIntroPhrase === true) {
        url.searchParams.set('skipIntroPhrase', '1');
      }

      return {
        definition: patternRegistry.open_chat_session,
        url: url.toString(),
        normalizedParams: {
          sessionId,
          mode,
          ...(employeeId ? { employeeId } : {}),
          ...(skipIntroPhrase === true ? { skipIntroPhrase } : {}),
        },
      };
    }
    case 'open_container_profile': {
      const containerId = trimString(
        input.containerId ??
          input.container_id ??
          input.containerProfileId ??
          input.container_profile_id ??
          input.profileId
      );
      if (!containerId) {
        throw new Error('open_container_profile requires a non-empty containerId parameter.');
      }
      return {
        definition: patternRegistry.open_container_profile,
        url: `${normalizedScheme}://container-profiles/${encodeURIComponent(containerId)}`,
        normalizedParams: { containerId },
      };
    }
    case 'open_browser_profile': {
      const browserId = trimString(
        input.browserId ??
          input.browser_id ??
          input.browserProfileId ??
          input.browser_profile_id ??
          input.profileId
      );
      if (!browserId) {
        throw new Error('open_browser_profile requires a non-empty browserId parameter.');
      }
      return {
        definition: patternRegistry.open_browser_profile,
        url: `${normalizedScheme}://browser-profiles/${encodeURIComponent(browserId)}`,
        normalizedParams: { browserId },
      };
    }
    default: {
      const neverPatternId: never = patternId;
      throw new Error(`Unsupported deep link pattern: ${String(neverPatternId)}`);
    }
  }
};
