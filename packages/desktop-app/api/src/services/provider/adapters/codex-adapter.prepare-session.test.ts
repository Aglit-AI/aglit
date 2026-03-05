/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('./provider-read-tool-mirror', () => ({
  mirrorProviderReadTool: jest.fn(),
}));

import { PathManager } from '../../../utils/path-manager';
import { CodexAdapter } from './codex-adapter';

describe('CodexAdapter prepareSession', () => {
  let tempRoot = '';

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-prepare-session-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('seeds session auth from app-managed Codex config before legacy home paths', () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');

    fs.mkdirSync(appCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });

    fs.writeFileSync(path.join(appCodexDir, 'auth.json'), '{"source":"app"}', 'utf8');
    fs.writeFileSync(path.join(appXdgCodexDir, 'config.toml'), 'source = "app-xdg"\n', 'utf8');

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    const sessionAuthPath = path.join(workingDirectory, '.codex-home', '.codex', 'auth.json');
    const sessionXdgConfigPath = path.join(
      workingDirectory,
      '.codex-home',
      '.config',
      'codex',
      'config.toml'
    );

    expect(fs.existsSync(sessionAuthPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(sessionAuthPath, 'utf8'))).toEqual({ source: 'app' });
    expect(fs.existsSync(sessionXdgConfigPath)).toBe(true);
    expect(fs.readFileSync(sessionXdgConfigPath, 'utf8')).toContain('app-xdg');
  });

  it('forces unified_exec and view_image off when --aglit-disable-tools is set', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--aglit-disable-tools'], 'hello');

    expect(sanitized.cliArgs).toContain('features.unified_exec=false');
    expect(sanitized.cliArgs).toContain('features.view_image_tool=false');
    expect(sanitized.cliArgs).toContain('tools.view_image=false');
    expect(sanitized.cliArgs).not.toContain('--aglit-disable-tools');
  });
});
