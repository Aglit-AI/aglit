import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let mockUserDataPath = path.join(os.tmpdir(), `aglit-global-skills-${Date.now().toString(36)}`);

jest.mock('../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => mockUserDataPath),
  },
}));

import { deleteGlobalSkill, listGlobalSkills } from './global-skills-service';

const getStorePath = (): string => path.join(mockUserDataPath, 'skills', 'global-skills.json');

describe('global-skills-service seed skills', () => {
  beforeEach(() => {
    mockUserDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-global-skills-'));
  });

  afterEach(() => {
    fs.rmSync(mockUserDataPath, { recursive: true, force: true });
  });

  it('seeds converted skills for removed custom tools', async () => {
    const skills = await listGlobalSkills();

    const byId = new Map(skills.map(skill => [skill.id, skill]));
    const googleSheets = byId.get('seed_custom_web_google_sheets');
    const google = byId.get('seed_custom_web_google');
    const gmail = byId.get('seed_custom_web_gmail');
    const googleCalendar = byId.get('seed_custom_web_google_calendar');
    const youtube = byId.get('seed_custom_web_youtube');
    const comfyUi = byId.get('seed_custom_comfy_ui');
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
    expect(gmail).toBeDefined();
    expect(googleCalendar).toBeDefined();
    expect(youtube).toBeDefined();
    expect(comfyUi).toBeDefined();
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

    const sheetsActions = new Set((googleSheets?.actions || []).map(action => action.name));
    expect(sheetsActions.has('open_sheet')).toBe(true);
    expect(sheetsActions.has('ask_gemini')).toBe(true);
    expect(sheetsActions.has('modify_sheet')).toBe(true);

    const gmailActions = new Set((gmail?.actions || []).map(action => action.name));
    expect(gmailActions.has('list_messages')).toBe(true);
    expect(gmailActions.has('compose_email')).toBe(true);
    expect(gmailActions.has('send_email')).toBe(true);

    const calendarActions = new Set((googleCalendar?.actions || []).map(action => action.name));
    expect(calendarActions.has('list_events')).toBe(true);
    expect(calendarActions.has('create_event')).toBe(true);
    expect(calendarActions.has('invite_attendees')).toBe(true);
    expect(calendarActions.has('send_invite')).toBe(true);

    const youtubeActions = new Set((youtube?.actions || []).map(action => action.name));
    expect(youtubeActions.has('play')).toBe(true);
    expect(youtubeActions.has('get_transcription')).toBe(true);
    expect(youtubeActions.has('google_login_assist')).toBe(true);

    const comfyActions = new Set((comfyUi?.actions || []).map(action => action.name));
    expect(comfyActions.has('status')).toBe(true);
    expect(comfyActions.has('open_ui')).toBe(true);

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
    expect(stored.seededPresetIds).toContain('seed_custom_web_gmail');
    expect(stored.seededPresetIds).toContain('seed_custom_web_google_calendar');
    expect(stored.seededPresetIds).toContain('seed_custom_web_youtube');
    expect(stored.seededPresetIds).toContain('seed_custom_comfy_ui');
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
    expect(chatgpt?.tags).toContain('remove-background');
    expect(chatgpt?.tags).toContain('transparent-png');

    const editImage = (chatgpt?.actions || []).find(action => action.id === 'action_edit_image');
    expect(editImage).toBeDefined();
    expect(editImage?.tags).toContain('remove-background');
    expect(editImage?.tags).toContain('transparent-png');

    // Keep initial variable referenced so lint/typecheck doesn't treat it as unused in strict modes.
    expect(initial.length).toBeGreaterThan(0);
  });
});
