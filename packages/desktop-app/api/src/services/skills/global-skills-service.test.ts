import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';
import { getManagedWorkspaceAgent } from '../workspace/workspace-service';

let mockUserDataPath = path.join(os.tmpdir(), `aglit-global-skills-${Date.now().toString(36)}`);

jest.mock('../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => mockUserDataPath),
    getCanonicalRuntimeRoot: jest.fn(() => null),
  },
}));

import {
  addGlobalSkillsToAgent,
  createGlobalSkill,
  deleteGlobalSkill,
  listGlobalSkills,
  listGlobalSkillsForAgent,
  replaceGlobalSkillsForAgent,
} from './global-skills-service';

const getStorePath = (): string => path.join(mockUserDataPath, 'skills', 'global-skills.json');
const getPackageResourcesPath = (): string => path.join(mockUserDataPath, 'workspaces.json');

const createManagedSkillFixturePackage = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-skill-fixture-'));
  const defaultsRoot = path.join(root, 'dist', 'defaults');
  fs.mkdirSync(path.join(defaultsRoot, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(defaultsRoot, 'skills'), { recursive: true });

  fs.writeFileSync(
    path.join(defaultsRoot, 'metadata.json'),
    JSON.stringify(
      {
        workspaceId: 'ws_fixture',
        slug: 'fixture-aglit',
        version: '1.0.0',
        displayName: 'Fixture Aglit',
        workspaceMemories: [{ id: 'fixture-note', content: 'Shared fixture observation.' }],
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(defaultsRoot, 'agents', 'user-agents.json'),
    JSON.stringify([{ id: 'fixture-employee', name: 'Fixture Employee' }]),
    'utf8'
  );
  fs.writeFileSync(path.join(defaultsRoot, 'tasks', 'tasks.json'), '[]', 'utf8');
  fs.writeFileSync(path.join(defaultsRoot, 'tools', 'custom-tools.json'), '[]', 'utf8');
  fs.writeFileSync(
    path.join(defaultsRoot, 'skills', 'skills.json'),
    JSON.stringify(
      [
        {
          id: 'managed-skill',
          name: 'Managed Fixture Skill',
          description: 'Managed fixture skill',
          kind: 'general',
          tags: ['fixture', 'managed'],
          content: 'Use managed fixture skill.',
          actions: [],
        },
      ],
      null,
      2
    ),
    'utf8'
  );

  return root;
};

const EXPECTED_BASIC_WEBSITE_ACTIONS: Record<string, string[]> = {
  seed_custom_web_amazon: [
    'open',
    'search',
    'view_cart',
    'track_orders',
    'view_deals',
    'view_lists',
  ],
  seed_custom_web_blockchain_explorer: ['get_transactions', 'get_address_info'],
  seed_custom_web_claude: [
    'open',
    'ask',
    'search_conversations',
    'new_chat',
    'open_settings',
    'google_login_assist',
  ],
  seed_custom_web_cloudflare: [
    'open',
    'view_domains',
    'register_domain',
    'view_dns',
    'view_waf',
    'view_firewall_rules',
    'view_analytics',
    'view_security_analytics',
    'view_ssl',
    'view_workers',
    'view_pages',
    'view_r2',
    'view_zero_trust',
  ],
  seed_custom_web_cnn: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  seed_custom_web_bbc: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  seed_custom_web_reuters: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_apnews: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_nytimes: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_washingtonpost: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_nbcnews: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_cbsnews: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_abcnews: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_confluence: ['open', 'search', 'open_space', 'open_page'],
  seed_custom_web_crunchyroll: ['open', 'search', 'play', 'play_on_tv', 'play_episode_on_tv'],
  seed_custom_web_datadog: [
    'open',
    'create_error_rate_dashboard',
    'create_error_rate_dashboard_api',
    'view_dashboards',
    'query_metrics_api',
    'list_api_keys',
    'list_application_keys',
    'open_api_keys',
    'open_application_keys',
    'create_api_key',
    'create_application_key',
    'create_monitor',
    'view_slos',
    'view_alarms',
    'view_alerts',
    'view_monitors',
    'view_logs',
    'view_apm',
    'view_infrastructure',
    'view_incidents',
    'search_logs',
  ],
  seed_custom_web_doordash: ['open', 'find_food', 'make_cart'],
  seed_custom_web_facebook: [
    'open',
    'view_timeline',
    'list_friends',
    'search_people',
    'open_profile',
    'view_messages',
    'send_message',
  ],
  seed_custom_web_facebook_friends: ['open', 'list_friends', 'search_friends'],
  seed_custom_web_facebook_message: ['open_profile', 'send_message'],
  seed_custom_web_foxnews: [
    'latest_news',
    'get_news_stores',
    'get_news_article',
    'get_news_articles',
  ],
  seed_custom_web_gemini: [
    'open',
    'check_login',
    'ask',
    'send_chat',
    'generate_image',
    'generate_video',
    'generate_audio',
    'attach_image',
    'upload_image',
    'submit_prompt',
    'check_result',
    'cdp_click_demo',
    'check_status',
    'search_conversations',
    'new_chat',
    'open_settings',
    'google_login_assist',
  ],
  seed_custom_web_grok: [
    'open',
    'check_login',
    'ask',
    'send_message',
    'imagine',
    'generate_image',
    'generate_video',
    'upload_image',
    'submit_prompt',
    'check_result',
    'search_conversations',
    'new_chat',
    'open_settings',
    'google_login_assist',
  ],
  seed_custom_web_jira: ['open', 'view_projects', 'search_issues', 'open_issue'],
  seed_custom_web_linear: [
    'open',
    'open_workspace',
    'view_my_issues',
    'search_issues',
    'open_issue',
    'open_project',
  ],
  seed_custom_web_linkedin: [
    'open',
    'search',
    'view_feed',
    'view_post',
    'make_post',
    'delete_post',
    'view_messages',
    'send_message',
    'google_login_assist',
  ],
  seed_custom_web_netflix: ['open', 'search', 'play', 'always_play', 'stop_always_play'],
  seed_custom_web_notion: ['open', 'search', 'open_page', 'new_page', 'google_login_assist'],
  seed_custom_web_open_evidence: ['open', 'search'],
  seed_custom_web_slack: ['open', 'open_workspace', 'open_channel', 'search'],
  seed_custom_web_smarttv_crunchyroll: ['discover', 'launch', 'play', 'macro'],
  seed_custom_web_suno: [
    'open',
    'generate_song',
    'generate_from_audio',
    'extend_song',
    'remix_song',
    'edit_song',
    'list_songs',
    'search_songs',
    'play_song',
    'download_audio',
    'google_login_assist',
    'list_google_accounts',
  ],
  seed_custom_web_tadai: [
    'open',
    'generate_song',
    'generate_from_audio',
    'search_songs',
    'play_song',
    'download_audio',
    'google_login_assist',
  ],
  seed_custom_web_udio: [
    'open',
    'generate_song',
    'generate_from_audio',
    'search_songs',
    'play_song',
    'download_audio',
    'google_login_assist',
  ],
  seed_custom_web_vercel: [
    'open',
    'new_project',
    'view_projects',
    'view_project',
    'view_deployments',
    'view_domains',
    'deploy',
    'open_link',
  ],
  seed_custom_web_weather: ['open', 'search'],
  seed_custom_web_wikipedia: ['open', 'search'],
  seed_custom_web_yahoo: ['open', 'search', 'search_news', 'latest_news'],
  seed_custom_web_yelp: ['open', 'find_food', 'get_restaurant_details'],
};

describe('global-skills-service seed skills', () => {
  beforeEach(() => {
    mockUserDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-global-skills-'));
    container.registerInstance('StorageManager', new FileStorageManager());
  });

  afterEach(() => {
    fs.rmSync(mockUserDataPath, { recursive: true, force: true });
  });

  it('seeds full website/app skill presets', async () => {
    const skills = await listGlobalSkills();

    const byId = new Map(skills.map(skill => [skill.id, skill]));
    const googleSheets = byId.get('seed_custom_web_google_sheets');
    const google = byId.get('seed_custom_web_google');
    const googleAnalytics = byId.get('seed_custom_web_google_analytics');
    const gmail = byId.get('seed_custom_web_gmail');
    const googleCalendar = byId.get('seed_custom_web_google_calendar');
    const youtube = byId.get('seed_custom_web_youtube');
    const amazon = byId.get('seed_custom_web_amazon');
    const chatgpt = byId.get('seed_custom_web_chatgpt');
    const meshy = byId.get('seed_custom_web_meshy_ai');
    const musescore = byId.get('seed_custom_musescore');
    const gimp = byId.get('seed_custom_gimp');
    const kdenlive = byId.get('seed_custom_kdenlive');
    const blender = byId.get('seed_custom_blender');
    const spotify = byId.get('seed_custom_spotify');
    const aglit = byId.get('seed_custom_aglit');
    const bambu = byId.get('seed_custom_bambu');

    expect(googleSheets).toBeDefined();
    expect(google).toBeDefined();
    expect(googleAnalytics).toBeDefined();
    expect(gmail).toBeDefined();
    expect(googleCalendar).toBeDefined();
    expect(youtube).toBeDefined();
    expect(amazon).toBeDefined();
    expect(chatgpt).toBeDefined();
    expect(meshy).toBeDefined();
    expect(musescore).toBeDefined();
    expect(gimp).toBeDefined();
    expect(kdenlive).toBeDefined();
    expect(blender).toBeDefined();
    expect(spotify).toBeDefined();
    expect(aglit).toBeDefined();
    expect(bambu).toBeDefined();
    expect(musescore?.appDisplayName).toBe('MuseScore');
    expect(kdenlive?.appDisplayName).toBe('Kdenlive');
    expect(blender?.appDisplayName).toBe('Blender');
    expect(aglit?.appDisplayName).toBe('Aglit Desktop');
    expect(chatgpt?.content).toContain('provider-native `imagegen` is the first choice');
    expect(chatgpt?.content).toContain('use this ChatGPT skill only as a fallback');

    const sheetsActions = new Set((googleSheets?.actions || []).map(action => action.name));
    expect(sheetsActions.has('open_sheet')).toBe(true);
    expect(sheetsActions.has('ask_gemini')).toBe(true);
    expect(sheetsActions.has('modify_sheet')).toBe(true);

    const gmailActions = new Set((gmail?.actions || []).map(action => action.name));
    expect(gmailActions.has('list_messages')).toBe(true);
    expect(gmailActions.has('compose_email')).toBe(true);
    expect(gmailActions.has('send_email')).toBe(true);

    const googleAnalyticsActions = new Set(
      (googleAnalytics?.actions || []).map(action => action.name)
    );
    expect(googleAnalyticsActions.has('ask')).toBe(true);
    expect(googleAnalyticsActions.size).toBe(1);

    const calendarActions = new Set((googleCalendar?.actions || []).map(action => action.name));
    expect(calendarActions.has('list_events')).toBe(true);
    expect(calendarActions.has('create_event')).toBe(true);
    expect(calendarActions.has('invite_attendees')).toBe(true);
    expect(calendarActions.has('send_invite')).toBe(true);

    const youtubeActions = new Set((youtube?.actions || []).map(action => action.name));
    expect(youtubeActions.has('play')).toBe(true);
    expect(youtubeActions.has('get_transcription')).toBe(true);
    expect(youtubeActions.has('google_login_assist')).toBe(true);

    const amazonActions = new Set((amazon?.actions || []).map(action => action.name));
    expect(amazonActions.has('search')).toBe(true);
    expect(amazonActions.has('view_cart')).toBe(true);
    expect(amazonActions.has('track_orders')).toBe(true);
    expect(amazonActions.has('view_deals')).toBe(true);
    expect(amazonActions.has('view_lists')).toBe(true);

    const museActions = new Set((musescore?.actions || []).map(action => action.name));
    expect(museActions.has('install_musescore')).toBe(true);
    expect(museActions.has('install_mcp_plugin')).toBe(true);
    expect(museActions.has('export_pdf')).toBe(true);

    const gimpActions = new Set((gimp?.actions || []).map(action => action.name));
    expect(gimpActions.has('install')).toBe(true);
    expect(gimpActions.has('setup_mcp')).toBe(true);

    const blenderActions = new Set((blender?.actions || []).map(action => action.name));
    expect(blenderActions.has('open_app')).toBe(true);
    expect(blenderActions.has('export_mesh')).toBe(true);

    const kdenliveActions = new Set((kdenlive?.actions || []).map(action => action.name));
    expect(kdenliveActions.has('check_install')).toBe(true);
    expect(kdenliveActions.has('render_project')).toBe(true);

    const spotifyActions = new Set((spotify?.actions || []).map(action => action.name));
    expect(spotifyActions.has('open')).toBe(true);
    expect(spotifyActions.has('play')).toBe(true);

    const aglitActions = new Set((aglit?.actions || []).map(action => action.name));
    expect(aglitActions.has('view_logs')).toBe(true);
    expect(aglitActions.has('execute_js')).toBe(true);

    const bambuActions = new Set((bambu?.actions || []).map(action => action.name));
    expect(bambuActions.has('list_printers')).toBe(true);
    expect(bambuActions.has('send_print')).toBe(true);

    const storePath = getStorePath();
    expect(fs.existsSync(storePath)).toBe(true);
    const stored = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as {
      seededPresetIds?: string[];
    };
    expect(Array.isArray(stored.seededPresetIds)).toBe(true);
    expect(stored.seededPresetIds).toContain('seed_custom_web_google_sheets');
    expect(stored.seededPresetIds).toContain('seed_custom_web_google_analytics');
    expect(stored.seededPresetIds).toContain('seed_custom_web_gmail');
    expect(stored.seededPresetIds).toContain('seed_custom_web_google_calendar');
    expect(stored.seededPresetIds).toContain('seed_custom_web_youtube');
    expect(stored.seededPresetIds).toContain('seed_custom_web_amazon');
    expect(stored.seededPresetIds).toContain('seed_custom_musescore');
    expect(stored.seededPresetIds).toContain('seed_custom_gimp');
    expect(stored.seededPresetIds).toContain('seed_custom_kdenlive');
    expect(stored.seededPresetIds).toContain('seed_custom_blender');
    expect(stored.seededPresetIds).toContain('seed_custom_spotify');
    expect(stored.seededPresetIds).toContain('seed_custom_aglit');
    expect(stored.seededPresetIds).toContain('seed_custom_bambu');
  });

  it('does not recreate a seeded preset after explicit deletion', async () => {
    const initial = await listGlobalSkills();
    const googleSkill = initial.find(skill => skill.id === 'seed_custom_web_google');
    expect(googleSkill).toBeDefined();

    const deleted = await deleteGlobalSkill(googleSkill?.id || '');
    expect(deleted).toBe(true);

    const afterDelete = await listGlobalSkills();
    expect(afterDelete.some(skill => skill.id === 'seed_custom_web_google')).toBe(false);
  });

  it('merges upgraded preset tags into existing seeded skills', async () => {
    const initial = await listGlobalSkills();
    const storePath = getStorePath();
    const rawStore = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as {
      version: number;
      skills: Array<any>;
      seededPresetIds: string[];
    };

    const chatgptIndex = rawStore.skills.findIndex(
      skill => skill && skill.id === 'seed_custom_web_chatgpt'
    );
    expect(chatgptIndex).toBeGreaterThanOrEqual(0);
    rawStore.skills[chatgptIndex].tags = ['chatgpt'];
    const editImageIndex = (rawStore.skills[chatgptIndex].actions || []).findIndex(
      (action: any) => action && action.id === 'action_edit_image'
    );
    expect(editImageIndex).toBeGreaterThanOrEqual(0);
    rawStore.skills[chatgptIndex].actions[editImageIndex].tags = ['chatgpt', 'edit_image'];

    fs.writeFileSync(storePath, JSON.stringify(rawStore, null, 2), 'utf-8');

    const refreshed = await listGlobalSkills();
    const chatgpt = refreshed.find(skill => skill.id === 'seed_custom_web_chatgpt');
    expect(chatgpt).toBeDefined();
    expect(chatgpt?.tags).toContain('image-editing');
    expect(chatgpt?.tags).toContain('openai');

    const editImage = (chatgpt?.actions || []).find(action => action.id === 'action_edit_image');
    expect(editImage).toBeDefined();
    expect(editImage?.tags).toContain('remove-background');
    expect(editImage?.tags).toContain('transparent-png');

    // Keep initial variable referenced so lint/typecheck doesn't treat it as unused in strict modes.
    expect(initial.length).toBeGreaterThan(0);
  });

  it('upgrades placeholder website presets with richer actions/content', async () => {
    await listGlobalSkills();
    const storePath = getStorePath();
    const rawStore = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as {
      version: number;
      skills: Array<any>;
      seededPresetIds: string[];
    };

    const amazonIndex = rawStore.skills.findIndex(
      skill => skill && skill.id === 'seed_custom_web_amazon'
    );
    expect(amazonIndex).toBeGreaterThanOrEqual(0);

    rawStore.skills[amazonIndex] = {
      ...rawStore.skills[amazonIndex],
      description: 'Amazon website actions.',
      content: 'Amazon browsing workflow.',
      actions: [
        {
          id: 'action_open',
          name: 'open',
          description: 'Open Amazon',
          content: 'Navigate to https://amazon.com and continue with the requested task.',
          tags: ['amazon', 'open', 'website'],
        },
      ],
    };

    fs.writeFileSync(storePath, JSON.stringify(rawStore, null, 2), 'utf-8');

    const refreshed = await listGlobalSkills();
    const amazon = refreshed.find(skill => skill.id === 'seed_custom_web_amazon');
    expect(amazon).toBeDefined();
    expect(amazon?.content).toContain('Amazon workflow recipe.');
    expect(amazon?.actions.some(action => action.name === 'search')).toBe(true);
    expect(amazon?.actions.some(action => action.name === 'view_cart')).toBe(true);

    const openAction = amazon?.actions.find(action => action.name === 'open');
    expect(openAction?.content).toContain('p1_browser action="navigate"');
  });

  it('keeps action parity for basic website tools and includes search guidance', async () => {
    const skills = await listGlobalSkills();
    const byId = new Map(skills.map(skill => [skill.id, skill]));

    for (const [skillId, expectedActions] of Object.entries(EXPECTED_BASIC_WEBSITE_ACTIONS)) {
      const skill = byId.get(skillId);
      expect(skill).toBeDefined();
      const actionNames = (skill?.actions || []).map(action => action.name);
      expect(actionNames).toEqual(expectedActions);

      const openAction = (skill?.actions || []).find(action => action.name === 'open');
      if (openAction) {
        const hasNavigateGuidance =
          openAction.content.includes('p1_browser action="navigate"') ||
          openAction.content.includes('Navigate to `https://');
        expect(hasNavigateGuidance).toBe(true);
      }

      for (const action of skill?.actions || []) {
        const isSearchAction =
          action.name === 'search' ||
          action.name.startsWith('search_') ||
          action.name === 'search_conversations';
        if (!isSearchAction) {
          continue;
        }
        const hasTemplateHint =
          action.content.includes('Search query templates:') ||
          action.content.includes('Search text templates:');
        const hasCustomSearchGuidance =
          action.content.includes('Use the ChatGPT sidebar or search UI') ||
          action.content.includes(
            'Filter visible library songs by case-insensitive substring match'
          );
        expect(hasTemplateHint || hasCustomSearchGuidance).toBe(true);
        if (hasTemplateHint) {
          expect(action.content).toContain('Return data format:');
        }
      }
    }
  });

  it('improves Amazon, Linear, and Yahoo skill guidance quality', async () => {
    const skills = await listGlobalSkills();
    const byId = new Map(skills.map(skill => [skill.id, skill]));

    const amazon = byId.get('seed_custom_web_amazon');
    const linear = byId.get('seed_custom_web_linear');
    const yahoo = byId.get('seed_custom_web_yahoo');

    expect(amazon).toBeDefined();
    expect(linear).toBeDefined();
    expect(yahoo).toBeDefined();

    const amazonSearch = amazon?.actions.find(action => action.name === 'search');
    const amazonCart = amazon?.actions.find(action => action.name === 'view_cart');
    expect(amazonSearch?.content).toContain('Search query templates:');
    expect(amazonSearch?.content).toContain('https://www.amazon.com/s?k=<query>');
    expect(amazonSearch?.content).toContain('"results"');
    expect(amazonCart?.content).toContain('/gp/cart/view.html');

    const linearSearchIssues = linear?.actions.find(action => action.name === 'search_issues');
    expect(linearSearchIssues?.content).toContain('Search query templates:');
    expect(linearSearchIssues?.content).toContain('assignee:me status:todo');
    expect(linearSearchIssues?.content).toContain('https://linear.app/issues?q=<query>');
    expect(linearSearchIssues?.content).toContain('"issues"');

    const yahooSearch = yahoo?.actions.find(action => action.name === 'search');
    const yahooSearchNews = yahoo?.actions.find(action => action.name === 'search_news');
    const yahooLatestNews = yahoo?.actions.find(action => action.name === 'latest_news');
    expect(yahooSearch?.content).toContain('Search query templates:');
    expect(yahooSearch?.content).toContain('https://search.yahoo.com/search?p=<query>');
    expect(yahooSearch?.content).toContain('"results"');
    expect(yahooSearchNews?.content).toContain('https://news.search.yahoo.com/search?p=<query>');
    expect(yahooSearchNews?.content).toContain('"articles"');
    expect(yahooLatestNews?.content).toContain('https://news.yahoo.com');
    expect(yahooLatestNews?.content).toContain('"articles"');
  });

  it('always exposes all skills to root-agent', async () => {
    const created = await createGlobalSkill({
      name: 'Root Access Test Skill',
      description: 'test',
      kind: 'general',
      content: 'test',
      tags: [],
      actions: [{ name: 'test_action', description: 'test', content: 'test', tags: [] }],
      agentIds: ['agent-alpha'],
    });

    expect(created.agentIds).toContain('root-agent');
    expect(created.agentIds).toContain('agent-alpha');

    const allSkills = await listGlobalSkills();
    const rootSkillsBefore = await listGlobalSkillsForAgent('root-agent');
    expect(rootSkillsBefore.length).toBe(allSkills.length);

    const rootSkillsAfterReplace = await replaceGlobalSkillsForAgent('root-agent', []);
    expect(rootSkillsAfterReplace.length).toBe(allSkills.length);
    expect(rootSkillsAfterReplace.some(skill => skill.id === created.id)).toBe(true);
  });

  it('adds skills for an agent without wiping existing linked skills', async () => {
    const first = await createGlobalSkill({
      name: 'Non Wipe Skill One',
      description: 'test',
      kind: 'general',
      content: 'test',
      tags: [],
      actions: [{ name: 'action_one', description: 'test', content: 'test', tags: [] }],
    });

    const second = await createGlobalSkill({
      name: 'Non Wipe Skill Two',
      description: 'test',
      kind: 'general',
      content: 'test',
      tags: [],
      actions: [{ name: 'action_two', description: 'test', content: 'test', tags: [] }],
    });

    await replaceGlobalSkillsForAgent('agent-non-wipe', [first.id]);

    const afterAdd = await addGlobalSkillsToAgent('agent-non-wipe', [second.id]);
    const ids = new Set(afterAdd.map(skill => skill.id));

    expect(ids.has(first.id)).toBe(true);
    expect(ids.has(second.id)).toBe(true);
    expect(afterAdd.length).toBeGreaterThanOrEqual(2);

    const readBack = await listGlobalSkillsForAgent('agent-non-wipe');
    const readBackIds = new Set(readBack.map(skill => skill.id));
    expect(readBackIds.has(first.id)).toBe(true);
    expect(readBackIds.has(second.id)).toBe(true);
  });

  it('includes managed package skills from tracked pointer references', async () => {
    const packageRoot = createManagedSkillFixturePackage();
    const defaultsRoot = path.join(packageRoot, 'dist', 'defaults');

    await container
      .resolve<FileStorageManager>('StorageManager')
      .put('workspaces', 'reference:ws_fixture', {
        id: 'ws_fixture',
        slug: 'fixture-aglit',
        displayName: 'Fixture Aglit',
        workspaceMemories: [{ id: 'fixture-note', content: 'Shared fixture observation.' }],
        sourceType: 'local_path',
        sourcePath: packageRoot,
        packageRoot,
        defaultsRoot,
        version: '1.0.0',
        source: 'defaults',
        updatePreference: 'latest',
        enabled: true,
        lastCheckedAt: new Date().toISOString(),
        lastSyncedAt: new Date().toISOString(),
        contentHash: 'fixturehash',
        counts: {
          agents: 0,
          tasks: 0,
          browserProfiles: 0,
          terminalProfiles: 0,
          desktopAppProfiles: 0,
          customTools: 0,
          skills: 1,
        },
      });

    try {
      const skills = await listGlobalSkills();
      const managed = skills.find(skill => skill.id === 'managed-skill');
      expect(managed).toBeDefined();
      expect(managed?.name).toBe('Managed Fixture Skill');
      expect(managed?.readOnly).toBe(true);
      expect(managed?.agentIds).toContain('fixture-employee');
      expect((await listGlobalSkillsForAgent('fixture-employee')).map(skill => skill.id)).toContain(
        'managed-skill'
      );
      const employee = await getManagedWorkspaceAgent(
        container.resolve<FileStorageManager>('StorageManager'),
        'ws_fixture',
        'fixture-employee'
      );
      expect(employee?.workspaceMemories).toEqual([
        { id: 'fixture-note', content: 'Shared fixture observation.' },
      ]);
      expect(employee?.extendedSystemPrompt).toContain('Shared fixture observation.');
      expect(managed?.managedSource).toEqual(
        expect.objectContaining({
          workspaceId: 'ws_fixture',
          resourceType: 'skill',
        })
      );
    } finally {
      fs.rmSync(packageRoot, { recursive: true, force: true });
    }
  });
});
