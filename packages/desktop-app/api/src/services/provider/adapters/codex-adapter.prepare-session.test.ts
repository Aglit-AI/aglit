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
    expect(sanitized.cliArgs).toContain('include_apply_patch_tool=false');
    expect(sanitized.cliArgs).toContain('experimental_use_freeform_apply_patch=false');
    expect(sanitized.cliArgs).not.toContain('--aglit-disable-tools');
  });

  it('enables native apply_patch tool when explicitly requested', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--aglit-enable-native-edit-tools'], 'hello');

    expect(sanitized.cliArgs).toContain('include_apply_patch_tool=true');
    expect(sanitized.cliArgs).toContain('experimental_use_freeform_apply_patch=true');
    expect(sanitized.cliArgs).not.toContain('--aglit-enable-native-edit-tools');
  });

  it('strips null bytes from prompt and provider args before spawn', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--model', 'gpt-5\u0000.4'], 'hello\u0000world');

    expect(sanitized.cliArgs).toContain('gpt-5.4');
    expect(sanitized.cliArgs).toContain('helloworld');
    expect(sanitized.promptText).toBe('helloworld');
    expect(sanitized.cliArgs.some(arg => arg.includes('\u0000'))).toBe(false);
  });

  it('includes p1_file guardrails only when p1_file is available', () => {
    const adapter = new CodexAdapter();

    const withFileTool = adapter.getProviderToolGuardrail({
      agentConfig: { toolIds: ['p1_file'] } as any,
    });
    expect(withFileTool).toContain('FILE READS:');
    expect(withFileTool).toContain('`p1_file` action="view"');
    expect(withFileTool).toContain('`p1_file` action="search_paths" with `file_pattern`');
    expect(withFileTool).toContain('`p1_file` action="search_content" with `pattern`');
    expect(withFileTool).toContain('Never use provider-native edit tools');
    expect(withFileTool).not.toContain('action="list"');

    const withoutFileTool = adapter.getProviderToolGuardrail({
      agentConfig: { toolIds: ['p1_browser'] } as any,
    });
    expect(withoutFileTool).not.toContain('FILE READS:');
    expect(withoutFileTool).not.toContain('`p1_file` action="view"');
    expect(withoutFileTool).toContain('`view_image` tool');
  });
});
