import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { employeeStoragePath } from '../identity/installed-employee-identity';
import { OPENAI_CODEX_REALTIME_VOICES } from '@aglit-ai/types';
import { downloadPublicAvatar } from './avatar-download';
import { inspectAvatarAsset } from './avatar-asset';
import { DEFAULT_STORYBOOK, type StorybookSettings, type AvatarAsset, type AvatarClip } from '@aglit-ai/types';

function identifier(value: string | undefined): string {
  if (!value || !/^[a-zA-Z0-9_-]{1,160}$/.test(value)) throw Error('An authenticated agent and existing chat session are required.');
  return value;
}
function text(value: unknown, label: string, max = 2048): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw Error(`Invalid ${label}.`);
  return value.trim();
}
function assetUrl(value: unknown): string {
  const url = text(value, 'asset URL');
  if (/^\/(?:models|session-assets)\//.test(url) && !url.includes('..') && !url.includes('\\')) return url;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw Error('Use an HTTPS asset URL or an imported session asset.');
  return parsed.href;
}
function avatar(value: unknown): AvatarAsset {
  const a = value as AvatarAsset;
  if (!a || !['image', 'gif', 'vrm'].includes(a.format)) throw Error('Choose image, GIF, or VRM.');
  const spriteSheet = a.spriteSheet;
  if (spriteSheet && (a.format !== 'image' || !Number.isInteger(spriteSheet.columns) || !Number.isInteger(spriteSheet.rows) || spriteSheet.columns < 1 || spriteSheet.rows < 1 || spriteSheet.columns > 16 || spriteSheet.rows > 16 || !Array.isArray(spriteSheet.blinkFrames) || spriteSheet.blinkFrames.length > 16 || ![spriteSheet.idleFrame, ...spriteSheet.blinkFrames].every(n => Number.isInteger(n) && n >= 0 && n < spriteSheet.columns * spriteSheet.rows))) throw Error('Invalid sprite sheet frames.');
  const mouth = a.mouth;
  if (mouth && ![mouth.x, mouth.y, mouth.width, mouth.height].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) throw Error('Mouth coordinates must be percentages from 0 to 100.');
  let states: AvatarAsset['states'];
  if (a.states !== undefined) {
    if (!a.states || typeof a.states !== 'object' || Array.isArray(a.states)) throw Error('Invalid avatar states.');
    const names = ['idle', 'looking', 'listening', 'thinking', 'happy', 'frowning', 'surprised'];
    states = {};
    for (const [name, state] of Object.entries(a.states)) {
      if (!names.includes(name) || !state || typeof state !== 'object' || Array.isArray(state)) throw Error('Invalid avatar state.');
      const mouth = state.mouth;
      if (mouth && ![mouth.x, mouth.y, mouth.width, mouth.height].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) throw Error('State mouth coordinates must be percentages from 0 to 100.');
      states[name as keyof NonNullable<AvatarAsset['states']>] = { url: assetUrl(state.url), ...(mouth ? { mouth } : {}) };
    }
  }
  return { name: text(a.name, 'avatar name', 80), ...(states ? { states } : {}), format: a.format, url: assetUrl(a.url), ...(a.talkingUrl ? { talkingUrl: assetUrl(a.talkingUrl) } : {}), ...(mouth ? { mouth } : {}), ...(spriteSheet ? { spriteSheet } : {}) };
}
function backgroundLayout(value: unknown): Pick<StorybookSettings['background'], 'url' | 'monitor' | 'character'> {
  const layout = value as StorybookSettings['background'];
  const result: Pick<StorybookSettings['background'], 'url' | 'monitor' | 'character'> = {};
  if (layout.url) result.url = assetUrl(layout.url);
  for (const key of ['monitor', 'character'] as const) {
    const rect = layout[key];
    if (rect === undefined) continue;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(n => Number.isFinite(n) && n >= 0 && n <= 100) || rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > 100 || rect.y + rect.height > 100) throw Error('Scene rectangles must fit within the image in percentages.');
    result[key] = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }
  if (result.monitor && !result.url) throw Error('A monitor needs a background image.');
  return result;
}
function clip(value: unknown): AvatarClip {
  const c = value as AvatarClip;
  if (!c || !['wave', 'nod', 'bounce', 'none'].includes(c.motion) || !Number.isFinite(c.durationMs) || c.durationMs < 200 || c.durationMs > 30000) throw Error('Use a supported motion lasting 200–30000 ms.');
  return { name: text(c.name, 'action name', 60), motion: c.motion, durationMs: c.durationMs, ...(c.url ? { url: assetUrl(c.url) } : {}) };
}

export async function runAvatarAction(input: Record<string, unknown>, scope: { employeeId: string; sessionId: string; userData: string; signal?: AbortSignal; defaults?: StorybookSettings }) {
  const agent = identifier(scope.employeeId);
  const session = identifier(scope.sessionId);
  const userData = scope.userData;
  if (!userData || !path.isAbsolute(userData)) throw Error('This tool requires the authorized runtime profile.');
  const sessionRoot = employeeStoragePath(userData, agent, 'sessions', session);
  // Do not create a new chat or follow an alternate session path supplied as an argument.
  if (!fs.statSync(sessionRoot).isDirectory() || fs.realpathSync(sessionRoot) !== sessionRoot) throw Error('Existing native session directory required.');
  const file = path.join(sessionRoot, 'storybook.json');
  const lock = file + '.lock';
  const fd = input.action === 'get' ? null : fs.openSync(lock, 'wx', 0o600);
  try {
    let state: StorybookSettings = structuredClone(scope.defaults ?? DEFAULT_STORYBOOK);
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 131072) throw Error('Invalid storybook settings file.');
      state = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (state.version !== 1) throw Error('Unsupported storybook settings version.');
    }
    let extra: Record<string, unknown> = {};
    switch (input.action) {
      case 'get': break;
      case 'set_enabled': {
        if (typeof input.enabled !== 'boolean') throw Error('enabled must be a boolean.');
        state.enabled = input.enabled; break;
      }
      case 'set_avatar': state.avatar = avatar(input.avatar); break;
      case 'set_background': {
        const bg = input.background as StorybookSettings['background'];
        if (!bg || !/^#[0-9a-f]{6}$/i.test(bg.color)) throw Error('Choose a six-digit background color.');
        if (bg.mobile && !bg.mobile.url) throw Error('A portrait layout needs a background image.');
        state.background = { color: bg.color, ...backgroundLayout(bg), ...(bg.mobile ? { mobile: backgroundLayout(bg.mobile) } : {}) }; break;
      }
      case 'set_voice': {
        // Selection is applied through the existing Codex harness on the next call.
        if (input.voice === '' || input.voice === null) { delete state.voice; break; }
        const voice = text(input.voice, 'voice', 80);
        if (!(OPENAI_CODEX_REALTIME_VOICES as readonly string[]).includes(voice)) throw Error('Choose an available Codex voice.');
        state.voice = voice; break;
      }
      case 'create_action': {
        const action = clip(input.clip);
        state.actions = [...state.actions.filter(a => a.name !== action.name), action];
        if (state.actions.length > 32) throw Error('Keep at most 32 actions.'); break;
      }
      case 'play_action': {
        const name = text(input.name, 'action name', 60);
        if (!state.actions.some(a => a.name === name)) throw Error('Create this action first.');
        state.activeAction = { name, at: Date.now() }; break;
      }
      case 'import_asset': {
        const source = text(input.filePath, 'local asset path', 4096);
        if (!path.isAbsolute(source)) throw Error('Select an absolute local file path.');
        const format = inspectAvatarAsset(source), ext = path.extname(source).toLowerCase();
        const folder = path.join(sessionRoot, 'storybook-assets'); fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        if (fs.realpathSync(folder) !== folder) throw Error('Invalid asset folder.');
        const name = crypto.randomUUID() + ext; fs.copyFileSync(source, path.join(folder, name), fs.constants.COPYFILE_EXCL);
        extra = { url: `/session-assets/${agent}/${session}/storybook-assets/${name}`, format }; break;
      }
      case 'download_asset': {
        const folder = path.join(sessionRoot, 'storybook-assets');
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        if (fs.realpathSync(folder) !== folder) throw Error('Invalid asset folder.');
        const downloaded = await downloadPublicAvatar(text(input.url, 'download URL'), folder, scope.signal);
        extra = { ...downloaded, url: `/session-assets/${agent}/${session}/storybook-assets/${path.basename(downloaded.filePath)}` };
        break;
      }
      case 'export': extra = { filePath: file, downloadUrl: `/session-assets/${agent}/${session}/storybook.json` }; break;
      default: throw Error('Unknown storybook action.');
    }
    if (!['get', 'download_asset', 'import_asset', 'export'].includes(String(input.action)) || input.action === 'export' && !fs.existsSync(file)) {
      const temporary = file + '.' + crypto.randomUUID() + '.tmp';
      try { fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' }); fs.renameSync(temporary, file); } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    }
    return { success: true, state, configured: fs.existsSync(file), ...extra };
  } finally { if (fd !== null) { fs.closeSync(fd); fs.unlinkSync(lock); } }
}
