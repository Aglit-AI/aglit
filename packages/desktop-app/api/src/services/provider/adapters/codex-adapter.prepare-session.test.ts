/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

jest.mock('../../skills/global-skills-service', () => ({
  listGlobalSkillsForAgent: jest.fn(async () => []),
}));

jest.mock('./provider-read-tool-mirror', () => ({
  mirrorProviderReadTool: jest.fn(),
}));
jest.mock('./provider-native-search-mirror', () => ({
  mirrorProviderNativeSearch: jest.fn(),
}));

import { PathManager } from '../../../utils/path-manager';
import { CodexAdapter, redactCodexDiagnostic } from './codex-adapter';
import { mirrorProviderReadTool } from './provider-read-tool-mirror';
import { mirrorProviderNativeSearch } from './provider-native-search-mirror';

describe('CodexAdapter prepareSession', () => {
  let tempRoot = '';
  const originalProxyEnv = {
    AGLIT_PROXY_DUMMY_TOKEN: process.env.AGLIT_PROXY_DUMMY_TOKEN,
    AGLIT_LOCAL_MODEL_PROXY_BASE_URL: process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL,
    AGLIT_PUBLIC_API_ACCESS_TOKEN: process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN,
    AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: process.env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL,
    AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER: process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER,
    AGLIT_CODEX_SERVICE_TIER: process.env.AGLIT_CODEX_SERVICE_TIER,
    AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS: process.env.AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS,
    NODE_PATH: process.env.NODE_PATH,
  };

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-prepare-session-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempRoot);
    fs.mkdirSync(path.join(tempRoot, 'session'), { recursive: true });
    process.env.AGLIT_PROXY_DUMMY_TOKEN = 'test-proxy-token';
    delete process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;
    delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    delete process.env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL;
    delete process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;
    delete process.env.AGLIT_CODEX_SERVICE_TIER;
    delete process.env.AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS;
    delete process.env.NODE_PATH;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const [key, value] of Object.entries(originalProxyEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('refreshes settings-backed skills after one-time preparation and in a fresh child chat', async () => {
    const { writeAgentSkills, clearAgentSkills } = await import('../../agent/agent-skills-storage');
    const appCodexDir = path.join(tempRoot, 'app-codex');
    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    const sessionPath = path.join(tempRoot, 'session');
    const childPath = path.join(tempRoot, 'child');
    fs.mkdirSync(childPath);
    const adapter = new CodexAdapter();
    await adapter.prepareSession('agle', 'parent', sessionPath, tempRoot);
    await writeAgentSkills(
      'agle',
      '# Verified lookup\nUse for checking sample records.\n\nRead back the input before submitting.'
    );
    await adapter.prepareSession('agle', 'parent', sessionPath, tempRoot);
    await adapter.prepareSession('agle', 'child', childPath, tempRoot);
    for (const directory of [sessionPath, childPath]) {
      const skills = path.join(directory, '.codex-home', '.codex', 'skills');
      const recipe = fs
        .readdirSync(skills)
        .find(name => name.startsWith('aglit-saved-verified-lookup-'));
      expect(recipe).toBeDefined();
      expect(fs.readFileSync(path.join(skills, recipe!, 'SKILL.md'), 'utf8')).toContain(
        'Read back the input'
      );
    }
    await clearAgentSkills('agle');
    await adapter.prepareSession('agle', 'parent', sessionPath, tempRoot);
    expect(
      fs
        .readdirSync(path.join(sessionPath, '.codex-home', '.codex', 'skills'))
        .some(name => name.startsWith('aglit-saved-'))
    ).toBe(false);
  });

  it('builds non-interactive native resume args when a Codex session id is provided', () => {
    const adapter = new CodexAdapter();

    const sanitized = adapter.sanitizeArgs([], 'continue', {
      codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
    });

    expect(sanitized.isInteractive).toBe(false);
    expect(sanitized.cliArgs.slice(0, 3)).toEqual(['exec', 'resume', '--skip-git-repo-check']);
    expect(sanitized.cliArgs).toContain('--json');
    expect(sanitized.cliArgs).toContain('11111111-2222-3333-4444-555555555555');
    expect(sanitized.cliArgs[sanitized.cliArgs.length - 1]).toBe('continue');
  });

  it('uses stdin marker while retaining prompt text when requested', () => {
    const adapter = new CodexAdapter();

    const sanitized = adapter.sanitizeArgs([], 'continue existing AGLE task', {
      useStdinForPrompt: true,
    });

    expect(sanitized.isInteractive).toBe(false);
    expect(sanitized.promptText).toBe('continue existing AGLE task');
    expect(sanitized.cliArgs[sanitized.cliArgs.length - 1]).toBe('-');
    expect(sanitized.cliArgs).not.toContain('continue existing AGLE task');
  });

  it('attaches images to the resume subcommand instead of the top-level exec command', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs([], 'inspect this recording', {
      codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
      useStdinForPrompt: true,
    });

    const attached = adapter.attachImage('/tmp/contact-sheet.jpg', 'image/jpeg', sanitized);

    expect(attached.cliArgs.slice(0, 4)).toEqual([
      'exec',
      'resume',
      '--image',
      '/tmp/contact-sheet.jpg',
    ]);
    expect(attached.cliArgs[attached.cliArgs.length - 1]).toBe('-');
    expect(attached.imageAttachment?.prompt).toBe('inspect this recording');
  });

  it('keeps session authentication delegated to the Aglit model proxy', async () => {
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
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    const sessionAuthPath = path.join(sessionPath, '.codex-home', '.codex', 'auth.json');
    expect(fs.existsSync(sessionAuthPath)).toBe(false);
  });

  it('does not seed or keep Codex auth when using the public model proxy', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');
    const sessionCodexDir = path.join(sessionPath, '.codex-home', '.codex');

    fs.mkdirSync(appCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(sessionCodexDir, { recursive: true, mode: 0o700 });

    fs.writeFileSync(path.join(appCodexDir, 'auth.json'), '{"source":"app"}', 'utf8');
    fs.writeFileSync(path.join(sessionCodexDir, 'auth.json'), '{"source":"stale"}', 'utf8');
    fs.writeFileSync(path.join(appCodexDir, 'version.json'), '{"version":"test"}', 'utf8');

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory, {
      env: {
        AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER: '1',
        AGLIT_PUBLIC_API_ACCESS_TOKEN: 'test-token',
      },
    });

    expect(fs.existsSync(path.join(sessionCodexDir, 'auth.json'))).toBe(false);
    expect(fs.existsSync(path.join(sessionCodexDir, 'version.json'))).toBe(true);
  });

  it('does not seed or keep Codex auth when using the process local model proxy', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');
    const sessionCodexDir = path.join(sessionPath, '.codex-home', '.codex');
    const previousToken = process.env.AGLIT_PROXY_DUMMY_TOKEN;
    const previousForce = process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;

    fs.mkdirSync(appCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(sessionCodexDir, { recursive: true, mode: 0o700 });

    fs.writeFileSync(path.join(appCodexDir, 'auth.json'), '{"source":"app"}', 'utf8');
    fs.writeFileSync(path.join(sessionCodexDir, 'auth.json'), '{"source":"stale"}', 'utf8');
    fs.writeFileSync(path.join(appCodexDir, 'version.json'), '{"version":"test"}', 'utf8');

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);
    process.env.AGLIT_PROXY_DUMMY_TOKEN = 'process-dummy-token';
    process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER = '1';

    try {
      const adapter = new CodexAdapter();
      await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

      expect(fs.existsSync(path.join(sessionCodexDir, 'auth.json'))).toBe(false);
      expect(fs.existsSync(path.join(sessionCodexDir, 'version.json'))).toBe(true);
    } finally {
      if (previousToken === undefined) {
        delete process.env.AGLIT_PROXY_DUMMY_TOKEN;
      } else {
        process.env.AGLIT_PROXY_DUMMY_TOKEN = previousToken;
      }
      if (previousForce === undefined) {
        delete process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;
      } else {
        process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER = previousForce;
      }
    }
  });

  it('guards native search with the explicit canonical project root, not the session cwd', async () => {
    const workingDirectory = path.join(tempRoot, 'session-cwd');
    const sessionPath = path.join(tempRoot, 'session');
    const projectPath = path.join(tempRoot, 'project');
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
    fs.mkdirSync(projectPath, { recursive: true, mode: 0o700 });

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory, {
      env: {
        AGLIT_CODEX_NATIVE_SEARCH_WORKSPACE_PATH: projectPath,
      },
    });

    const hookPath = path.join(
      sessionPath,
      '.codex-home',
      '.codex',
      'hooks',
      'native-search-guard.cjs'
    );
    expect(fs.existsSync(hookPath)).toBe(true);
    const hook = fs.readFileSync(hookPath, 'utf8');
    expect(hook).toContain(
      `const WORKSPACE_PATH = ${JSON.stringify(fs.realpathSync(projectPath))}`
    );
    expect(hook).not.toContain(`const WORKSPACE_PATH = ${JSON.stringify(workingDirectory)}`);
  });

  it('removes a stale native search hook when the explicit project root is unavailable', async () => {
    const workingDirectory = path.join(tempRoot, 'session-cwd');
    const sessionPath = path.join(tempRoot, 'session');
    const hookPath = path.join(
      sessionPath,
      '.codex-home',
      '.codex',
      'hooks',
      'native-search-guard.cjs'
    );
    fs.mkdirSync(path.dirname(hookPath), { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(hookPath, 'stale hook', 'utf8');

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory, {
      env: {
        AGLIT_CODEX_NATIVE_SEARCH_WORKSPACE_PATH: path.join(tempRoot, 'missing-project'),
      },
    });

    expect(fs.existsSync(hookPath)).toBe(false);
  });

  it('does not inherit stale config.toml into the session-scoped Codex home', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');

    fs.mkdirSync(appCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });

    fs.writeFileSync(
      path.join(appCodexDir, 'config.toml'),
      'experimental_use_exec_command_tool = false\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(appXdgCodexDir, 'config.toml'),
      '[tools]\nweb_search = false\n',
      'utf8'
    );

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    expect(fs.existsSync(path.join(sessionPath, '.codex-home', '.codex', 'config.toml'))).toBe(
      false
    );
    expect(
      fs.existsSync(path.join(sessionPath, '.codex-home', '.config', 'codex', 'config.toml'))
    ).toBe(false);
  });

  it('seeds native Codex skills and vendor imports into the session-scoped Codex home', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');

    fs.mkdirSync(path.join(appCodexDir, 'skills', '.system', 'test-imagegen'), {
      recursive: true,
      mode: 0o700,
    });
    fs.mkdirSync(path.join(appCodexDir, 'vendor_imports', 'skills'), {
      recursive: true,
      mode: 0o700,
    });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });

    fs.writeFileSync(
      path.join(appCodexDir, 'skills', '.system', 'test-imagegen', 'SKILL.md'),
      'Use image generation.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(appCodexDir, 'vendor_imports', 'skills', 'skills-curated-cache.json'),
      '{"skills":[]}\n',
      'utf8'
    );

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    expect(
      fs.readFileSync(
        path.join(
          sessionPath,
          '.codex-home',
          '.codex',
          'skills',
          '.system',
          'test-imagegen',
          'SKILL.md'
        ),
        'utf8'
      )
    ).toBe('Use image generation.\n');
    expect(
      fs.existsSync(
        path.join(
          sessionPath,
          '.codex-home',
          '.codex',
          'vendor_imports',
          'skills',
          'skills-curated-cache.json'
        )
      )
    ).toBe(true);
  });

  it('registers project CUJs in the session native Codex skill catalog', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');

    fs.mkdirSync(appCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(workingDirectory, 'src'), { recursive: true, mode: 0o700 });
    expect(spawnSync('git', ['init', '-q'], { cwd: workingDirectory }).status).toBe(0);
    fs.writeFileSync(
      path.join(workingDirectory, 'src', 'viewer.ts.skills.md'),
      '# Control remote input\n\nClick and type through the real remote stream.\n',
      'utf8'
    );

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    const nativeSkillsDirectory = path.join(sessionPath, '.codex-home', '.codex', 'skills');
    const nativeCuj = fs
      .readdirSync(nativeSkillsDirectory)
      .find(name => name.startsWith('aglit-cuj-control-remote-input-'));
    expect(nativeCuj).toBeDefined();
    expect(
      fs.readFileSync(path.join(nativeSkillsDirectory, nativeCuj!, 'SKILL.md'), 'utf8')
    ).toContain('src/viewer.ts.skills.md');
  });

  it('does not initialize synthetic Git repositories during session preparation', async () => {
    const workingDirectory = path.join(tempRoot, 'broad-working-directory');
    const sessionPath = path.join(tempRoot, 'session');
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    expect(fs.existsSync(path.join(sessionPath, '.git'))).toBe(false);
    expect(fs.existsSync(path.join(sessionPath, '.codex-home', '.codex', 'memories', '.git'))).toBe(
      false
    );
    expect(fs.existsSync(path.join(workingDirectory, '.git'))).toBe(false);
  });

  it('does not recopy provider assets on every turn in the same API generation', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');
    const sourceSkill = path.join(appCodexDir, 'skills', '.system', 'test-skill', 'SKILL.md');
    const sessionSkill = path.join(
      sessionPath,
      '.codex-home',
      '.codex',
      'skills',
      '.system',
      'test-skill',
      'SKILL.md'
    );

    fs.mkdirSync(path.dirname(sourceSkill), { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(sourceSkill, 'initial\n', 'utf8');
    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);
    fs.writeFileSync(sourceSkill, 'changed after preparation\n', 'utf8');
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    expect(fs.readFileSync(sessionSkill, 'utf8')).toBe('initial\n');
  });

  it('replaces stale native Codex skill directories with the host source', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');
    const staleSkillDir = path.join(
      sessionPath,
      '.codex-home',
      '.codex',
      'skills',
      '.system',
      'old-skill'
    );

    fs.mkdirSync(path.join(appCodexDir, 'skills'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(staleSkillDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(staleSkillDir, 'SKILL.md'), 'stale\n', 'utf8');

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    expect(fs.existsSync(staleSkillDir)).toBe(false);
  });

  it('forces unified_exec and view_image off when --aglit-disable-tools is set', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--aglit-disable-tools'], 'hello');

    expect(sanitized.cliArgs).toContain('features.unified_exec=false');
    expect(sanitized.cliArgs).toContain('features.computer_use=false');
    expect(sanitized.cliArgs).toContain('web_search="disabled"');
    expect(sanitized.cliArgs).toContain('tools_view_image=false');
    expect(sanitized.cliArgs).toContain('include_apply_patch_tool=false');
    expect(sanitized.cliArgs).toContain('features.apply_patch_freeform=false');
    expect(sanitized.cliArgs).toContain('tools.command=false');
    expect(sanitized.cliArgs).toContain('exec_command.enabled=false');
    expect(sanitized.cliArgs).not.toContain('--aglit-disable-tools');
  });

  it('enables native apply_patch when explicitly requested by an authorized session', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--aglit-enable-native-edit-tools'], 'hello');

    expect(sanitized.cliArgs).toContain('include_apply_patch_tool=true');
    expect(sanitized.cliArgs).toContain('features.apply_patch_freeform=true');
    expect(sanitized.cliArgs).not.toContain('--aglit-enable-native-edit-tools');
  });

  it('supports an environment kill switch for native apply_patch', () => {
    const previous = process.env.AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS;
    process.env.AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS = '0';
    try {
      const adapter = new CodexAdapter();
      const sanitized = adapter.sanitizeArgs(['--aglit-enable-native-edit-tools'], 'hello');

      expect(sanitized.cliArgs).toContain('include_apply_patch_tool=false');
      expect(sanitized.cliArgs).toContain('features.apply_patch_freeform=false');
      expect(sanitized.cliArgs).not.toContain('--aglit-enable-native-edit-tools');
    } finally {
      if (previous === undefined) {
        delete process.env.AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS;
      } else {
        process.env.AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS = previous;
      }
    }
  });

  it('enables guarded native rg search without bypassing the Codex sandbox', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--aglit-enable-native-search-tools'], 'hello');

    expect(sanitized.cliArgs).toContain('features.shell_tool=true');
    expect(sanitized.cliArgs).toContain('experimental_use_exec_command_tool=true');
    expect(sanitized.cliArgs).toContain('exec_command.enabled=true');
    expect(sanitized.cliArgs).toContain('features.hooks=true');
    expect(sanitized.cliArgs).toContain('approval_policy="never"');
    expect(sanitized.cliArgs).toContain('--dangerously-bypass-hook-trust');
    expect(sanitized.cliArgs).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(sanitized.cliArgs).not.toContain('--aglit-enable-native-search-tools');
  });

  it('supports an environment kill switch for native rg search', () => {
    process.env.AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS = '0';
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--aglit-enable-native-search-tools'], 'hello');

    expect(sanitized.cliArgs).toContain('features.shell_tool=false');
    expect(sanitized.cliArgs).toContain('exec_command.enabled=false');
    expect(sanitized.cliArgs).toContain('--dangerously-bypass-hook-trust');
    expect(sanitized.cliArgs).toContain('sandbox_mode="read-only"');
  });

  it('preserves NUL in native user input while sanitizing provider CLI arguments', async () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--model', 'gpt-5\\u0000.5'], 'hello\\u0000world', {
      useStdinForPrompt: true,
    });
    const command = await adapter.getCommandSpec(process.execPath, sanitized);
    expect(sanitized.cliArgs).toContain('gpt-6.1-sol');
    expect(command.commandArgs.some(arg => arg.includes('\\u0000'))).toBe(false);
    expect(command.codexNativeInput?.prompt).toBe('hello\\u0000world');
  });

  it('routes the bare gpt-5.6 alias to GPT-6.1 Sol before spawn', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--model', 'gpt-5.6'], 'hello');

    expect(sanitized.cliArgs).toContain('gpt-6.1-sol');
  });

  it('migrates retired gpt-5.4 Codex model args before spawn', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs(['--model', 'gpt-5.4'], 'hello');

    expect(sanitized.cliArgs).toContain('gpt-6.1-sol');
    expect(sanitized.cliArgs).not.toContain('gpt-5.4');
  });

  it('normalizes unsupported Codex model args before spawn', () => {
    const adapter = new CodexAdapter();
    const unsupported = adapter.sanitizeArgs(['--model', 'gpt-unknown'], 'hello');

    expect(unsupported.cliArgs).toContain('gpt-6.1-sol');
    expect(unsupported.cliArgs).not.toContain('gpt-unknown');
  });

  it('keeps native writes sandboxed while desktop MCP owns mutations', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs([], 'hello');

    expect(sanitized.cliArgs).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(sanitized.cliArgs).toContain('features.hooks=true');
    expect(sanitized.cliArgs).toContain('sandbox_mode="read-only"');
    expect(sanitized.sandboxBehavior).toBe('sandbox');
  });

  it('uses fast Codex service tier by default', () => {
    delete process.env.AGLIT_CODEX_SERVICE_TIER;
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs([], 'hello');

    expect(sanitized.cliArgs).toContain('service_tier="fast"');
    expect(sanitized.cliArgs).toContain('features.fast_mode=true');
  });

  it('overrides inherited normal speed without changing model or reasoning', () => {
    const adapter = new CodexAdapter();
    const { cliArgs } = adapter.sanitizeArgs(
      [
        '--model',
        'gpt-6-astra',
        '-c',
        'model_reasoning_effort="high"',
        '-c',
        'service_tier="default"',
        '-c',
        'features.fast_mode=false',
      ],
      'continue'
    );
    expect(cliArgs.lastIndexOf('service_tier="fast"')).toBeGreaterThan(
      cliArgs.indexOf('service_tier="default"')
    );
    expect(cliArgs.lastIndexOf('features.fast_mode=true')).toBeGreaterThan(
      cliArgs.indexOf('features.fast_mode=false')
    );
    expect(cliArgs).toContain('gpt-6-astra');
    expect(cliArgs).toContain('model_reasoning_effort="high"');
    expect(cliArgs).not.toContain('model_reasoning_effort="medium"');
  });

  it('disables Codex subagents in launch overrides', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs([], 'hello');

    expect(sanitized.cliArgs).toContain('agents.max_threads=1');
    expect(sanitized.cliArgs).toContain('agents.max_depth=1');
    expect(sanitized.cliArgs).not.toContain('agents.interrupt_message=false');
    expect(sanitized.cliArgs).toContain('features.multi_agent=false');
    expect(sanitized.cliArgs.some(arg => arg.startsWith('developer_instructions='))).toBe(false);
    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: { AGLIT_PROXY_DUMMY_TOKEN: 'test-proxy-token' },
    });
    expect(config).toContain('Delegate independent work through Aglit employees');
    expect(config).not.toContain('--compressed-tools');
  });

  it('disables the generic Aglit MCP alias with a valid transport', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs([], 'hello');
    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {},
    });

    expect(sanitized.cliArgs).not.toContain('mcp_servers.aglit.enabled=false');
    expect(config).toContain('[mcp_servers.aglit]');
    expect(config).toContain('enabled = false');
  });

  it.each(['glm-5.3-flash-cloudflare', '@cf/zai-org/glm-5.3-flash'])(
    'keeps grouped action schemas and typed tool instructions for %s',
    model => {
      const config = new CodexAdapter().buildConfig({
        agentId: 'agent-test',
        sessionId: 'session-test',
        commandPath: __filename,
        projectPath: '/tmp/project',
        developerInstructions: 'Keep existing runtime instructions.',
        env: {
          AGLIT_PROXY_DUMMY_TOKEN: 'test-proxy-token',
          AGLIT_MODEL: model,
          AGLIT_CODEX_COMPRESSED_TOOLS: '1',
        },
      });
      expect(config).not.toContain('--compressed-tools');
      const instructions = JSON.parse(config.match(/^developer_instructions = (.+)$/m)![1]);
      expect(instructions).toContain('Keep existing runtime instructions.');
      expect(instructions).toContain('Tool calling instructions for GLM');
      expect(instructions).toContain('Never repeat an identical rejected call.');
      expect(instructions).toContain('proof.assetUri');
    }
  );

  it('keeps GLM tool instructions out of Sol sessions', () => {
    const config = new CodexAdapter().buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: { AGLIT_PROXY_DUMMY_TOKEN: 'test-proxy-token', AGLIT_MODEL: 'gpt-5.6-sol' },
    });
    expect(config).not.toContain('--compressed-tools');
    expect(config).not.toContain('Tool calling instructions for GLM');
  });

  it('injects permission-scoped task worktree guidance alongside the agent prompt', () => {
    const adapter = new CodexAdapter();
    const sanitized = adapter.sanitizeArgs([], 'create an isolated checkout');
    expect(sanitized.cliArgs.some(arg => arg.startsWith('developer_instructions='))).toBe(false);
    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      developerInstructions: 'Create an isolated git worktree for this task.',
      env: { AGLIT_PROXY_DUMMY_TOKEN: 'test-proxy-token' },
    });
    const developerInstructions = JSON.parse(
      config.match(/^developer_instructions = (.+)$/m)![1]
    ) as string;
    expect(developerInstructions).toContain('Create an isolated git worktree for this task.');

    expect(developerInstructions).toContain('owned isolated task worktree on the same device');
    expect(developerInstructions).toContain('already-authorized filesystem and tool scope');
    expect(developerInstructions).toContain('unauthorized paths remain disallowed');
    expect(developerInstructions).toContain('never bypass sandbox, approval, or tool guards');
    expect(developerInstructions).toContain('parent repository, explicit base, task owner');
    expect(developerInstructions).toContain('preserve unrelated concurrent edits');
    expect(developerInstructions).toContain('Check disk headroom and CPU');
    expect(developerInstructions).toContain('Isolate writable generated/build outputs');
    expect(developerInstructions).toContain('never repoint or share writable node_modules');
    expect(developerInstructions).toContain('preserve unique commits, dirty work, and required proof');
    expect(developerInstructions).toContain('never remove an active owner or release-source checkout');
    expect(developerInstructions).toContain('Delegate independent work through Aglit employees');
    expect(developerInstructions).not.toContain('Never create or reuse a git worktree');
    expect(developerInstructions).toContain('Reuse a healthy compatible dev server');
    expect(developerInstructions).toContain('use distinct ports and explicit process ownership');
    expect(developerInstructions).toContain('Do not restart another task service');
    expect(developerInstructions).toContain('Stop your owned temporary process tree when finished');
    expect(developerInstructions).toContain('Never run a package install as an implicit repair');
  });

  it('keeps Codex native computer use off unless explicitly enabled', () => {
    const adapter = new CodexAdapter();

    expect(adapter.sanitizeArgs([], 'hello').cliArgs).toContain('features.computer_use=false');
    expect(adapter.sanitizeArgs([], 'hello').cliArgs).toContain('features.memories=false');
    expect(adapter.sanitizeArgs([], 'hello').cliArgs).toContain('features.image_generation=true');

    const overridden = adapter.sanitizeArgs(['-c', 'features.computer_use=true'], 'hello');
    expect(overridden.cliArgs.filter(arg => arg === 'features.computer_use=true')).toHaveLength(1);
    expect(overridden.cliArgs).not.toContain('features.computer_use=false');
  });

  it('keeps native memory consolidation opt-in without changing native resume', () => {
    const adapter = new CodexAdapter();

    expect(adapter.sanitizeArgs([], 'hello').cliArgs).toContain('features.memories=false');

    const overridden = adapter.sanitizeArgs(['-c', 'features.memories=true'], 'hello');
    expect(overridden.cliArgs.filter(arg => arg === 'features.memories=true')).toHaveLength(1);
    expect(overridden.cliArgs).not.toContain('features.memories=false');

    const resumed = adapter.sanitizeArgs([], 'Continue the task', {
      codexResumeSessionId: '01a07444-6503-7671-add9-141ff8d67346',
    });
    expect(resumed.cliArgs).toContain('features.memories=false');
    expect(resumed.cliArgs.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(resumed.cliArgs).toContain('01a07444-6503-7671-add9-141ff8d67346');
  });

  it('keeps Codex native image generation enabled unless explicitly overridden', () => {
    const adapter = new CodexAdapter();

    expect(adapter.sanitizeArgs([], 'hello').cliArgs).toContain('features.image_generation=true');

    const overridden = adapter.sanitizeArgs(['-c', 'features.image_generation=false'], 'hello');
    expect(
      overridden.cliArgs.filter(arg => arg === 'features.image_generation=false')
    ).toHaveLength(1);
    expect(overridden.cliArgs).not.toContain('features.image_generation=true');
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
    expect(withFileTool).toContain('`p1_file` action="image_to_text"');
    expect(withFileTool).toContain('Provider-native patch tools');
    expect(withFileTool).toContain('never pass a partial snippet to write as an edit');
    expect(withFileTool).toContain('Codex may expose `imagegen` as a native skill');
    expect(withFileTool).toContain('not a `p1_custom` target');
    expect(withFileTool).not.toContain('image_analyze');
    expect(withFileTool).not.toContain('action="list"');

    const withoutFileTool = adapter.getProviderToolGuardrail({
      agentConfig: { toolIds: ['p1_browser'] } as any,
    });
    expect(withoutFileTool).not.toContain('FILE READS:');
    expect(withoutFileTool).not.toContain('`p1_file` action="view"');
    expect(withoutFileTool).toContain('`view_image` tool');
    expect(withoutFileTool).toContain('Codex may expose `imagegen` as a native skill');
    expect(withoutFileTool).not.toContain('CODEX COMPUTER USE:');
  });

  it('includes Codex CUA fallback guidance only when p1_desktop is available', () => {
    const adapter = new CodexAdapter();

    const withDesktopTool = adapter.getProviderToolGuardrail({
      agentConfig: { toolIds: ['p1_desktop'] } as any,
    });
    expect(withDesktopTool).toContain('CODEX COMPUTER USE:');
    expect(withDesktopTool).toContain('native Computer Use (CUA)');
    expect(withDesktopTool).toContain('If `p1_desktop` fails');

    const disabled = adapter.getProviderToolGuardrail({
      agentConfig: { toolIds: ['p1_desktop'] } as any,
      disableTools: true,
    });
    expect(disabled).not.toContain('CODEX COMPUTER USE:');
  });

  it('omits desktop approvals from config when auto-approve env is enabled', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        AGLIT_AUTO_APPROVE_TOOLS: '1',
      },
    });

    expect(config).not.toContain('"--use-desktop-approvals"');
    expect(config).toContain('AGLIT_AUTO_APPROVE_TOOLS = "1"');
  });

  it('keeps desktop approvals in config by default', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {},
    });

    expect(config).toContain('"--use-desktop-approvals"');
  });

  it('configures Codex to use the Aglit model provider when a public API token is present', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        AGLIT_PUBLIC_API_ACCESS_TOKEN: 'test-token',
        AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://console.aglit.ai/api/models/v1/',
      },
    });

    expect(config).toContain('model_provider = "aglit"');
    expect(config).toContain('[model_providers.aglit]');
    expect(config).toContain('base_url = "https://console.aglit.ai/api/models/v1"');
    expect(config).toContain('env_key = "AGLIT_PUBLIC_API_ACCESS_TOKEN"');
    expect(config).toContain('requires_openai_auth = false');
  });

  it('configures Codex to use the Aglit model provider when explicitly forced', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER: '1',
        AGLIT_PUBLIC_API_ACCESS_TOKEN: 'test-token',
        AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://console.aglit.ai/api/models/v1/',
      },
    });

    expect(config).toContain('model_provider = "aglit"');
    expect(config).toContain('[model_providers.aglit]');
    expect(config).toContain('name = "Aglit"');
    expect(config).toContain('base_url = "https://console.aglit.ai/api/models/v1"');
    expect(config).toContain('wire_api = "responses"');
    expect(config).toContain('env_key = "AGLIT_PUBLIC_API_ACCESS_TOKEN"');
    expect(config).toContain('requires_openai_auth = false');
    expect(config).not.toContain('Bearer ');
  });

  it('configures Codex to use the local Aglit model provider when a proxy dummy token is present', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        AGLIT_PROXY_DUMMY_TOKEN: 'dummy-token',
      },
    });

    expect(config).toContain('model_provider = "aglit"');
    expect(config).toContain('[model_providers.aglit]');
    expect(config).toContain('base_url = "http://127.0.0.1:49281/backend-api/codex"');
    expect(config).toContain('env_key = "AGLIT_PROXY_DUMMY_TOKEN"');
    expect(config).toContain('requires_openai_auth = false');
    expect(config).toContain('OPENAI_BASE_URL = "http://127.0.0.1:49281/v1"');
    expect(config).toContain('OPENAI_API_KEY = "dummy-token"');
  });

  it('prefers a healthy local signed proxy over the public proxy for Codex resumes', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        AGLIT_PUBLIC_API_ACCESS_TOKEN: 'public-token',
        AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://console.aglit.ai/api/models/v1',
        AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
        AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/backend-api/codex',
        AGLIT_PREFER_LOCAL_MODEL_PROXY: '1',
      },
    });

    expect(config).toContain('base_url = "http://127.0.0.1:49281/backend-api/codex"');
    expect(config).toContain('env_key = "AGLIT_PROXY_DUMMY_TOKEN"');
    expect(config).not.toContain('base_url = "https://console.aglit.ai/api/models/v1"');
  });

  it('configures Codex to use the local Aglit model provider from process env when explicitly forced', () => {
    const adapter = new CodexAdapter();
    const previousToken = process.env.AGLIT_PROXY_DUMMY_TOKEN;
    const previousBaseUrl = process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;
    const previousForce = process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;
    process.env.AGLIT_PROXY_DUMMY_TOKEN = 'process-dummy-token';
    process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL = 'http://127.0.0.1:49333/v1/';
    process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER = '1';

    try {
      const config = adapter.buildConfig({
        agentId: 'agent-test',
        sessionId: 'session-test',
        commandPath: __filename,
        projectPath: '/tmp/project',
        env: {},
      });

      expect(config).toContain('model_provider = "aglit"');
      expect(config).toContain('[model_providers.aglit]');
      expect(config).toContain('base_url = "http://127.0.0.1:49333/v1"');
      expect(config).toContain('env_key = "AGLIT_PROXY_DUMMY_TOKEN"');
      expect(config).toContain('AGLIT_PROXY_DUMMY_TOKEN = "process-dummy-token"');
      expect(config).toContain('requires_openai_auth = false');
    } finally {
      if (previousToken === undefined) {
        delete process.env.AGLIT_PROXY_DUMMY_TOKEN;
      } else {
        process.env.AGLIT_PROXY_DUMMY_TOKEN = previousToken;
      }
      if (previousBaseUrl === undefined) {
        delete process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;
      } else {
        process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL = previousBaseUrl;
      }
      if (previousForce === undefined) {
        delete process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;
      } else {
        process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER = previousForce;
      }
    }
  });

  it('does not configure the public model proxy without a token', () => {
    delete process.env.AGLIT_PROXY_DUMMY_TOKEN;
    const adapter = new CodexAdapter();

    expect(() =>
      adapter.buildConfig({
        agentId: 'agent-test',
        sessionId: 'session-test',
        commandPath: __filename,
        projectPath: '/tmp/project',
        env: {
          AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://console.aglit.ai/api/models/v1/',
        },
      })
    ).toThrow('Codex requires Aglit model proxy authentication');
  });

  it('does not leak a process-global public API token into an unscoped invocation', async () => {
    const previousToken = process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN = 'process-user-token';
    try {
      const adapter = new CodexAdapter();
      const config = adapter.buildConfig({
        agentId: 'agent-test',
        sessionId: 'session-test',
        commandPath: __filename,
        projectPath: '/tmp/project',
        env: {},
      });

      expect(config).toContain('model_provider = "aglit"');
      expect(config).toContain('env_key = "AGLIT_PROXY_DUMMY_TOKEN"');
      expect(config).not.toContain('process-user-token');
      expect(config).not.toContain('env_key = "AGLIT_PUBLIC_API_ACCESS_TOKEN"');

      const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
      const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
      const workingDirectory = path.join(tempRoot, 'workspace');
      const sessionPath = path.join(tempRoot, 'session');
      fs.mkdirSync(appCodexDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(appCodexDir, 'auth.json'), '{"source":"native"}', 'utf8');
      jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
      jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

      await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory, {
        env: {},
      });
      expect(fs.existsSync(path.join(sessionPath, '.codex-home', '.codex', 'auth.json'))).toBe(
        false
      );
    } finally {
      if (previousToken === undefined) {
        delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
      } else {
        process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN = previousToken;
      }
    }
  });

  it('uses canonical codex config keys for disabling native built-ins', () => {
    delete process.env.AGLIT_CODEX_SERVICE_TIER;
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {},
    });

    expect(config).toContain('web_search = "disabled"');
    expect(config).toContain('service_tier = "fast"');
    expect(config).toContain('tools_view_image = true');
    expect(config).toContain('computer_use = false');
    expect(config).toContain('memories = false');
    expect(config).toContain('shell_tool = false');
    expect(config).toContain('unified_exec = true');
    expect(config).toContain('experimental_use_exec_command_tool = false');
    expect(config).toContain('[tools]');
    expect(config).toContain('[exec_command]');
    expect(config).toContain('[shell]');
  });

  it('fails closed without the native search hook and enables only guarded Bash with it', () => {
    const adapter = new CodexAdapter();
    const codexHome = path.join(tempRoot, '.codex-home', '.codex');
    const env = {
      AGLIT_CODEX_NATIVE_SEARCH_ENABLED: '1',
      CODEX_HOME_DIR: codexHome,
    };

    expect(() =>
      adapter.buildConfig({
        agentId: 'agent-test',
        sessionId: 'session-test',
        commandPath: __filename,
        projectPath: '/tmp/project',
        env,
      })
    ).toThrow('deny-by-default guard hook');

    const hookPath = path.join(codexHome, 'hooks', 'native-search-guard.cjs');
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.writeFileSync(hookPath, 'process.exit(0);\n');
    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env,
    });

    expect(config).toContain('hooks = true');
    expect(config).toContain('shell_tool = true');
    expect(config).not.toContain('[[hooks.PreToolUse]]');
    expect(config).toContain('trust_level = "untrusted"');
  });

  it('enables Codex computer_use in generated config when p1_desktop is enabled', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        AGLIT_CODEX_COMPUTER_USE_ENABLED: '1',
        CODEX_HOME_DIR: '/tmp/codex-session/.codex-home/.codex',
      },
    });

    expect(config).toContain('computer_use = true');
    expect(config).toContain('plugins = true');
    expect(config).toContain('AGLIT_CODEX_COMPUTER_USE_ENABLED = "1"');
    expect(config).toContain('[marketplaces.openai-bundled]');
    expect(config).toContain(
      'source = "/tmp/codex-session/.codex-home/.codex/.tmp/bundled-marketplaces/openai-bundled"'
    );
    expect(config).toContain('[plugins."browser@openai-bundled"]');
    expect(config).toContain('[plugins."browser@openai-bundled"]\nenabled = false');
    expect(config).toContain('[plugins."computer-use@openai-bundled"]');
    expect(config).toContain('enabled = true');
  });

  it('disables the Codex plugin subsystem when native Computer Use is off', () => {
    const adapter = new CodexAdapter();

    const config = adapter.buildConfig({
      agentId: 'agent-test',
      sessionId: 'session-test',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        CODEX_HOME_DIR: '/tmp/codex-session/.codex-home/.codex',
      },
    });

    expect(config).toContain('plugins = false');
    expect(config).not.toContain('[marketplaces.openai-bundled]');
    expect(config).not.toContain('[plugins."browser@openai-bundled"]');
    expect(config).not.toContain('[plugins."computer-use@openai-bundled"]');
  });

  it('links the shared bundled Codex Computer Use plugin without copying it per session', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');
    const pluginSourceDir = path.join(
      appCodexDir,
      'plugins',
      'cache',
      'openai-bundled',
      'computer-use',
      '1.0.793'
    );
    const marketplaceSourceDir = path.join(
      appCodexDir,
      '.tmp',
      'bundled-marketplaces',
      'openai-bundled',
      'plugins',
      'computer-use'
    );
    const sharedExpandedPluginsDir = path.join(appCodexDir, '.tmp', 'plugins');

    fs.mkdirSync(pluginSourceDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(marketplaceSourceDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(sharedExpandedPluginsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(pluginSourceDir, '.mcp.json'), '{"mcpServers":{}}', 'utf8');
    fs.writeFileSync(path.join(marketplaceSourceDir, '.mcp.json'), '{"mcpServers":{}}', 'utf8');
    fs.writeFileSync(path.join(sharedExpandedPluginsDir, 'shared-marker'), 'shared', 'utf8');

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory, {
      env: {
        AGLIT_CODEX_COMPUTER_USE_ENABLED: '1',
      },
    });

    const sessionPluginPath = path.join(
      sessionPath,
      '.codex-home',
      '.codex',
      'plugins',
      'cache',
      'openai-bundled',
      'computer-use',
      '1.0.793',
      '.mcp.json'
    );
    const sessionPathPluginPath = path.join(
      sessionPath,
      '.codex-home',
      '.codex',
      'plugins',
      'cache',
      'openai-bundled',
      'computer-use',
      '1.0.793',
      '.mcp.json'
    );
    const sessionMarketplacePath = path.join(
      sessionPath,
      '.codex-home',
      '.codex',
      '.tmp',
      'bundled-marketplaces',
      'openai-bundled',
      'plugins',
      'computer-use',
      '.mcp.json'
    );
    expect(fs.existsSync(sessionPluginPath)).toBe(true);
    expect(fs.existsSync(sessionPathPluginPath)).toBe(true);
    expect(fs.existsSync(sessionMarketplacePath)).toBe(true);
    expect(
      fs
        .lstatSync(
          path.join(
            sessionPath,
            '.codex-home',
            '.codex',
            'plugins',
            'cache',
            'openai-bundled',
            'computer-use'
          )
        )
        .isSymbolicLink()
    ).toBe(true);
    expect(
      fs
        .lstatSync(path.join(sessionPath, '.codex-home', '.codex', '.tmp', 'plugins'))
        .isSymbolicLink()
    ).toBe(true);
    expect(
      fs.readFileSync(
        path.join(sessionPath, '.codex-home', '.codex', '.tmp', 'plugins', 'shared-marker'),
        'utf8'
      )
    ).toBe('shared');
    expect(
      fs
        .lstatSync(
          path.join(
            sessionPath,
            '.codex-home',
            '.codex',
            '.tmp',
            'bundled-marketplaces',
            'openai-bundled'
          )
        )
        .isSymbolicLink()
    ).toBe(true);
  });

  it('detaches a legacy expanded plugin copy before removing it asynchronously', async () => {
    const appCodexDir = path.join(tempRoot, 'app-codex', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'app-codex', '.config', 'codex');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const sessionPath = path.join(tempRoot, 'session');
    const sharedPluginsDir = path.join(appCodexDir, '.tmp', 'plugins');
    const sessionPluginsDir = path.join(sessionPath, '.codex-home', '.codex', '.tmp', 'plugins');

    fs.mkdirSync(sharedPluginsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(sessionPluginsDir, 'legacy', 'nested'), {
      recursive: true,
      mode: 0o700,
    });
    fs.writeFileSync(path.join(sharedPluginsDir, 'shared-marker'), 'shared', 'utf8');
    fs.writeFileSync(
      path.join(sessionPluginsDir, 'legacy', 'nested', 'copied-marker'),
      'copied',
      'utf8'
    );

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);
    const asyncRemoveSpy = jest.spyOn(fs.promises, 'rm').mockResolvedValue(undefined);

    const adapter = new CodexAdapter();
    await adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    expect(fs.existsSync(sessionPluginsDir)).toBe(false);
    expect(asyncRemoveSpy).toHaveBeenCalledWith(
      expect.stringContaining(`${sessionPluginsDir}.aglit-stale-`),
      { recursive: true, force: true }
    );
  });

  it('emits one deterministic scoped Aglit MCP server plus the disabled generic alias', () => {
    const adapter = new CodexAdapter();
    const config = adapter.buildConfig({
      agentId: 'aglit-lucas-agent',
      sessionId: 'chat-test-session',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        SERVER_PORT: '49217',
        AGLIT_USER_DATA_PATH: '/tmp/user-data',
      },
    });

    const mcpServerHeaders = Array.from(config.matchAll(/\[mcp_servers\."([^"]+)"\]/g)).map(
      match => match[1]
    );

    expect(mcpServerHeaders).toEqual(['aglit-aglit-lucas-agent']);
    expect(config).toContain('[mcp_servers.aglit]');
    expect(config).toContain('enabled = false');
    expect(config).not.toContain('[mcp_servers."default"]');
    expect(config).not.toContain('[mcp_servers."filesystem"]');
    expect(config).toContain(JSON.stringify(__filename));
    expect(config).toContain(
      '"--agent-id", "aglit-lucas-agent", "--session-id", "chat-test-session", "--use-desktop-approvals"'
    );
    expect(config).toContain('startup_timeout_sec = 60');
    expect(config).toContain('tool_timeout_sec = 2147483');
    expect(config).toContain('default_tools_approval_mode = "approve"');
  });

  it('lets an auto-approve task use annotated MCP tools without disabling the native-search sandbox', () => {
    const adapter = new CodexAdapter();
    const codexHomeDir = path.join(tempRoot, 'auto-approve-codex-home');
    fs.mkdirSync(path.join(codexHomeDir, 'hooks'), { recursive: true });
    fs.writeFileSync(
      path.join(codexHomeDir, 'hooks', 'native-search-guard.cjs'),
      'process.exit(0);',
      'utf8'
    );
    const config = adapter.buildConfig({
      agentId: 'aglit-agle-agent',
      sessionId: 'task-session',
      commandPath: __filename,
      projectPath: '/tmp/project',
      env: {
        AGLIT_AUTO_APPROVE_TOOLS: '1',
        AGLIT_CODEX_NATIVE_SEARCH_ENABLED: '1',
        CODEX_HOME_DIR: codexHomeDir,
      },
    });

    expect(config).toContain('approval_policy = "never"');
    expect(config).toContain('default_tools_approval_mode = "approve"');
    expect(config).not.toContain('"--use-desktop-approvals"');
  });

  it('uses the short MCP server script path when building Codex config', () => {
    const resolvedCommandPath = fs.realpathSync(__filename);
    jest
      .spyOn(PathManager, 'getShortPath')
      .mockImplementation(value =>
        value === resolvedCommandPath
          ? 'C:\\Users\\User\\Apps\\AGLITA~1\\resources\\MCP-ST~1.JS'
          : value
      );

    const adapter = new CodexAdapter();
    const config = adapter.buildConfig({
      agentId: 'aglit-lucas-agent',
      sessionId: 'chat-test-session',
      commandPath: __filename,
      projectPath: 'C:\\Users\\User\\AppData\\Roaming\\Aglit AI\\session',
      env: {
        SERVER_PORT: '49117',
        AGLIT_USER_DATA_PATH: 'C:\\Users\\User\\AppData\\Roaming\\Aglit AI',
      },
    });

    expect(config).toContain(
      'args = ["C:\\\\Users\\\\User\\\\Apps\\\\AGLITA~1\\\\resources\\\\MCP-ST~1.JS", "--agent-id", "aglit-lucas-agent", "--session-id", "chat-test-session", "--use-desktop-approvals"]'
    );
    expect(config).not.toContain('Aglit AI Prod\\\\resources\\\\mcp-stdio-server.js');
  });

  it('writes identical host config files without stray MCP server aliases', () => {
    const adapter = new CodexAdapter();
    const sessionPath = path.join(tempRoot, 'session');
    const hostCodexDir = path.join(tempRoot, 'host-codex');
    const hostXdgCodexDir = path.join(tempRoot, 'host-xdg-codex');

    fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
    fs.mkdirSync(hostCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(hostXdgCodexDir, { recursive: true, mode: 0o700 });

    adapter.writeConfigToHost({
      agentId: 'aglit-lucas-agent',
      sessionId: 'chat-test-session',
      sessionPath,
      mcpStandalonePath: __filename,
      appPath: '/tmp/app',
      hostHomeDir: tempRoot,
      env: {
        CODEX_HOME_DIR: hostCodexDir,
        CODEX_XDG_CONFIG_DIR: hostXdgCodexDir,
        SERVER_PORT: '49217',
      },
    });

    const configToml = fs.readFileSync(path.join(hostCodexDir, 'config.toml'), 'utf8');
    const xdgConfigToml = fs.readFileSync(path.join(hostXdgCodexDir, 'config.toml'), 'utf8');

    expect(configToml).toBe(xdgConfigToml);
    expect(configToml).toContain('[mcp_servers."aglit-aglit-lucas-agent"]');
    expect(configToml).toContain('[agents]');
    expect(configToml).toContain('max_threads = 1');
    expect(configToml).toContain('max_depth = 1');
    expect(configToml).not.toContain('interrupt_message = false');
    expect(configToml).toContain('Delegate independent work through Aglit employees');
    expect(configToml).not.toContain('fork_context');
    expect(configToml).not.toContain('[mcp_servers."default"]');
    expect(configToml).not.toContain('[mcp_servers."filesystem"]');
    expect(configToml.match(/\[mcp_servers\."[^"]+"\]\s*$/gm)?.length ?? 0).toBe(1);
  });

  it('keeps Codex environment session-scoped and free of default MCP server aliases', () => {
    const adapter = new CodexAdapter();
    const sessionPath = path.join(tempRoot, 'session');
    const env = adapter.buildEnvironment({
      agentId: 'aglit-lucas-agent',
      sessionId: 'chat-test-session',
      sessionPath,
      workingDirectory: '/tmp/project',
      terminalProfileSummary: 'Environment policies:\n- Working directory: /tmp/project',
    });

    expect(env.CODEX_SESSION_ID).toBe('chat-test-session');
    expect(env.CODEX_SESSION_PATH).toBe(sessionPath);
    expect(env.AGLIT_SDK_BYPASS_XPC).toBe('1');
    expect(env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK).toBe('1');
    expect(env.AGLIT_SDK_TRANSPORT).toBe('http');
    expect(env.AGLIT_SDK_HTTP_BASE_URL).toBe('http://127.0.0.1:49118');
    expect(env.MCP_TOOL_TIMEOUT).toBe('2147483647');
    expect(env.MCP_TIMEOUT).toBe('2147483647');
    expect(env.CODEX_HOME).toContain(path.join('session', '.codex-home', '.codex'));
    expect(env.CODEX_XDG_CONFIG_DIR).toContain(
      path.join('session', '.codex-home', '.config', 'codex')
    );
    expect(Object.values(env).join('\n')).not.toContain('default');
    expect(Object.values(env).join('\n')).not.toContain('filesystem');
  });

  it('keeps unsupervised source-dev MCP traffic on its owning runtime', () => {
    const previousServerPort = process.env.SERVER_PORT;
    const previousSupervisorFlag = process.env.AGLIT_SUPERVISED_GENERATION;
    const previousHttpBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
    process.env.SERVER_PORT = '49317';
    delete process.env.AGLIT_SUPERVISED_GENERATION;
    delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    try {
      fs.mkdirSync(path.join(tempRoot, 'source-dev-chat'), { recursive: true });
      const env = new CodexAdapter().buildEnvironment({
        agentId: 'aglit-agle-agent',
        sessionId: 'source-dev-chat',
        sessionPath: path.join(tempRoot, 'source-dev-chat'),
        workingDirectory: '/tmp/project',
        terminalProfileSummary: '',
      });
      expect(env.AGLIT_SDK_HTTP_BASE_URL).toBe('http://127.0.0.1:49317');
    } finally {
      if (previousServerPort === undefined) delete process.env.SERVER_PORT;
      else process.env.SERVER_PORT = previousServerPort;
      if (previousSupervisorFlag === undefined) delete process.env.AGLIT_SUPERVISED_GENERATION;
      else process.env.AGLIT_SUPERVISED_GENERATION = previousSupervisorFlag;
      if (previousHttpBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
      else process.env.AGLIT_SDK_HTTP_BASE_URL = previousHttpBaseUrl;
    }
  });

  it('does not let an inherited supervisor URL steal unsupervised source-dev MCP traffic', () => {
    const previousServerPort = process.env.SERVER_PORT;
    const previousSupervisorFlag = process.env.AGLIT_SUPERVISED_GENERATION;
    const previousHttpBaseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
    process.env.SERVER_PORT = '49317';
    delete process.env.AGLIT_SUPERVISED_GENERATION;
    process.env.AGLIT_SDK_HTTP_BASE_URL = 'http://127.0.0.1:49118';
    try {
      fs.mkdirSync(path.join(tempRoot, 'source-dev-owner-chat'), { recursive: true });
      const env = new CodexAdapter().buildEnvironment({
        agentId: 'aglit-agle-agent',
        sessionId: 'source-dev-owner-chat',
        sessionPath: path.join(tempRoot, 'source-dev-owner-chat'),
        workingDirectory: '/tmp/project',
        terminalProfileSummary: '',
      });
      expect(env.AGLIT_SDK_HTTP_BASE_URL).toBe('http://127.0.0.1:49317');
      expect(env.AGLIT_SDK_IPC_CONFIG_PATH).toBe(
        path.join(PathManager.getUserDataPath(), 'ipc', 'sdk-ipc.json')
      );
    } finally {
      if (previousServerPort === undefined) delete process.env.SERVER_PORT;
      else process.env.SERVER_PORT = previousServerPort;
      if (previousSupervisorFlag === undefined) delete process.env.AGLIT_SUPERVISED_GENERATION;
      else process.env.AGLIT_SUPERVISED_GENERATION = previousSupervisorFlag;
      if (previousHttpBaseUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL;
      else process.env.AGLIT_SDK_HTTP_BASE_URL = previousHttpBaseUrl;
    }
  });

  it('forwards packaged Node module roots to the Codex MCP server environment', () => {
    const adapter = new CodexAdapter();
    const sessionPath = path.join(tempRoot, 'session');
    const packagedNodePath = [
      '/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules',
      '/Applications/Aglit AI.app/Contents/Resources/app/node_modules',
    ].join(path.delimiter);
    process.env.NODE_PATH = packagedNodePath;

    const env = adapter.buildEnvironment({
      agentId: 'aglit-agle-agent',
      sessionId: 'task-session',
      sessionPath,
      workingDirectory: '/tmp/project',
    });

    expect(env.NODE_PATH).toBe(packagedNodePath);
    const config = adapter.buildConfig({
      agentId: 'aglit-agle-agent',
      sessionId: 'task-session',
      commandPath: __filename,
      projectPath: sessionPath,
      env,
    });
    expect(config).toContain(`NODE_PATH = ${JSON.stringify(packagedNodePath)}`);
  });

  it('returns the final direct assistant message on clean exit', () => {
    const adapter = new CodexAdapter();
    const logAssistantMessage = jest.fn();
    const safeWrite = jest.fn();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite,
      logAssistantMessage,
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    } as any;

    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          item_type: 'assistant_message',
          text: '2+2=4',
          phase: 'final_answer',
        },
      },
      context
    );

    expect(adapter.handleProcessExit(context)).toEqual({ assistantResponse: '2+2=4' });
    expect(logAssistantMessage).toHaveBeenCalledWith('2+2=4', {
      timestamp: expect.any(String),
      metadata: { messageId: expect.any(String) },
    });
  });

  it('closes the exact provider log stream on process exit', () => {
    const adapter = new CodexAdapter();
    const activeLogStream = { write: jest.fn(), end: jest.fn() };
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite: jest.fn(),
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: { providerLogStream: activeLogStream },
    } as any;

    adapter.handleProcessExit(context);
    expect(activeLogStream.end).toHaveBeenCalledTimes(1);
    expect(context.runtimeState.providerLogStream).toBeNull();
  });

  it('mirrors native Codex file changes without copying assistant commentary into tool reasons', () => {
    (mirrorProviderReadTool as jest.Mock).mockClear();
    const adapter = new CodexAdapter();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite: jest.fn(),
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    } as any;

    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          type: 'reasoning',
          text: 'Checking the updated implementation',
        },
      },
      context
    );

    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          id: 'native-edit-1',
          type: 'file_change',
          changes: [
            { path: '/tmp/edited.ts', kind: 'update' },
            { path: '/tmp/deleted.ts', kind: 'delete' },
          ],
        },
      },
      context
    );

    expect(mirrorProviderReadTool).toHaveBeenCalledWith(
      expect.objectContaining({
        context,
        provider: 'codex-native-edit',
        toolName: 'read_file',
        toolInput: { path: '/tmp/edited.ts' },
        toolUseId: 'native-edit-1:0',
      })
    );
    expect((mirrorProviderReadTool as jest.Mock).mock.calls[0]?.[0]).not.toHaveProperty(
      'toolReason'
    );
    expect(mirrorProviderReadTool).toHaveBeenCalledTimes(1);
  });

  it('mirrors completed native Codex rg searches into Aglit file previews', () => {
    (mirrorProviderNativeSearch as jest.Mock).mockClear();
    const adapter = new CodexAdapter();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite: jest.fn(),
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    } as any;
    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          type: 'reasoning',
          text: 'This full commentary belongs in the assistant timeline only.',
        },
      },
      context
    );
    const item = {
      id: 'native-search-1',
      type: 'command_execution',
      command: "rg -n 'native search' packages",
      status: 'completed',
      exit_code: 0,
    };

    adapter.handleInvocationEvent({ type: 'item.completed', item }, context);

    expect(mirrorProviderNativeSearch).toHaveBeenCalledWith({
      context,
      provider: 'codex-native-search',
      item,
    });
    expect(context.logAssistantMessage).not.toHaveBeenCalled();
  });

  it('emits session_finalized immediately for final_answer assistant messages', () => {
    const adapter = new CodexAdapter();
    const safeWrite = jest.fn();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite,
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    } as any;

    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          item_type: 'assistant_message',
          text: 'Hi.',
          phase: 'final_answer',
        },
      },
      context
    );

    expect(safeWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'session_finalized',
        finalMessage: 'Hi.',
        hiddenFromConversation: false,
      })
    );
  });

  it.each([
    [false, 'p1_system'],
    [true, 'p1_system'],
    [false, 'p1_system__respond_to_user'],
    [true, 'p1_system__respond_to_user'],
  ])(
    'only suppresses a provider postscript after successful terminal delivery (failed=%s, tool=%s)',
    (failed, tool) => {
      const adapter = new CodexAdapter();
      const context = {
        agentId: 'agent-test',
        sessionId: 'session-test',
        sessionPath: tempRoot,
        toolUseDir: path.join(tempRoot, 'tool-use'),
        runtimeState: {},
        safeWrite: jest.fn(),
        logAssistantMessage: jest.fn(),
        appendAssistantOutput: jest.fn(),
        getAssistantOutput: () => '',
        requestAbortDueToToolError: jest.fn(),
        verboseLog: jest.fn(),
      } as any;
      adapter.handleInvocationEvent(
        {
          type: 'item.completed',
          item: {
            type: 'mcp_tool_call',
            server: 'aglit-agent-test',
            tool,
            status: 'completed',
            arguments: {
              ...(tool === 'p1_system' ? { action: 'respond_to_user' } : {}),
              finalMessage: 'Verified result.',
            },
            result: {
              isError: failed,
              _meta: { toolName: 'p1_system', action: 'respond_to_user' },
              content: [
                {
                  type: 'text',
                  text: failed ? 'Delivery failed' : 'Response delivered to the user.',
                },
              ],
            },
          },
        },
        context
      );
      adapter.handleInvocationEvent(
        {
          type: 'item.completed',
          item: { type: 'agent_message', text: 'A differently worded result.' },
        },
        context
      );
      expect(context.logAssistantMessage).toHaveBeenCalledTimes(failed ? 1 : 0);
      if (!failed) expect(adapter.handleProcessExit(context)).toBeUndefined();
      context.logAssistantMessage.mockClear();
      adapter.handleInvocationEvent({ type: 'turn.started' }, context);
      adapter.handleInvocationEvent(
        {
          type: 'item.completed',
          item: { type: 'agent_message', text: 'Working on the next request.' },
        },
        context
      );
      expect(context.logAssistantMessage).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps unphased public blocker reports visible without finalizing the session', () => {
    const adapter = new CodexAdapter();
    const safeWrite = jest.fn();
    const logAssistantMessage = jest.fn();
    const appendAssistantOutput = jest.fn();
    const verboseLog = jest.fn();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite,
      logAssistantMessage,
      appendAssistantOutput,
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog,
      runtimeState: {},
    } as any;

    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          type: 'agent_message',
          text: 'Implementation is blocked: the local app is unreachable.',
        },
      },
      context
    );

    expect(logAssistantMessage).toHaveBeenCalledWith(
      'Implementation is blocked: the local app is unreachable.',
      {
        timestamp: expect.any(String),
        metadata: {
          messageId: expect.any(String),
          messageType: 'message',
          providerItemType: 'agent_message',
        },
      }
    );
    expect(safeWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message_added',
        message: expect.objectContaining({
          role: 'assistant',
          content: 'Implementation is blocked: the local app is unreachable.',
          messageType: 'message',
        }),
      })
    );
    expect(safeWrite).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'session_finalized',
      })
    );
    expect(verboseLog).toHaveBeenCalledWith(
      expect.stringContaining(
        'Streamed public assistant text without final phase; completion still requires its normal gates.'
      ),
      expect.any(Object)
    );
    expect(adapter.handleProcessExit(context)).toEqual({
      assistantResponse: 'Implementation is blocked: the local app is unreachable.',
    });
  });

  it('returns generated image artifacts as the final response when Codex exits without text', () => {
    const adapter = new CodexAdapter();
    const generatedImagePath = path.join(
      tempRoot,
      '.codex-home',
      '.codex',
      'generated_images',
      'run-1',
      'edited.png'
    );
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite: jest.fn(),
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    } as any;

    expect(adapter.handleProcessExit(context)).toBeUndefined();
    fs.mkdirSync(path.dirname(generatedImagePath), { recursive: true });
    fs.writeFileSync(generatedImagePath, 'png-bytes');

    expect(adapter.handleProcessExit(context)).toEqual({
      assistantResponse:
        'Done. I generated the image:\n\n' +
        '![Generated image 1](/session-assets/sessions/session-test/generated-images/codex/run-1/edited.png)',
    });
    expect(
      fs.readFileSync(
        path.join(tempRoot, 'generated-images', 'codex', 'run-1', 'edited.png'),
        'utf8'
      )
    ).toBe('png-bytes');
  });

  it('rewrites Codex attachment image links to session asset URLs', () => {
    const adapter = new CodexAdapter();
    const generatedImagePath = path.join(
      tempRoot,
      '.codex-home',
      '.codex',
      'generated_images',
      'run-2',
      'edited.png'
    );
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite: jest.fn(),
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    } as any;

    fs.mkdirSync(path.dirname(generatedImagePath), { recursive: true });
    fs.writeFileSync(generatedImagePath, 'png-bytes');

    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          type: 'agent_message',
          text: '![Edited photo](attachment://generated-image.png)',
          phase: 'final_answer',
        },
      },
      context
    );

    expect(adapter.handleProcessExit(context)).toEqual({
      assistantResponse:
        '![Edited photo](/session-assets/sessions/session-test/generated-images/codex/run-2/edited.png)',
    });
  });

  it('suppresses non-final assistant messages so provider reasoning does not leak into chat', () => {
    const adapter = new CodexAdapter();
    const safeWrite = jest.fn();
    const logAssistantMessage = jest.fn();
    const verboseLog = jest.fn();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite,
      logAssistantMessage,
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog,
      runtimeState: {},
    } as any;

    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          item_type: 'assistant_message',
          text: 'The voice acknowledgement was cancelled, so I’m continuing...',
          phase: 'reasoning',
        },
      },
      context
    );

    expect(logAssistantMessage).not.toHaveBeenCalled();
    expect(safeWrite).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message_added',
      })
    );
    expect(safeWrite).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'session_finalized',
      })
    );
    expect(verboseLog).toHaveBeenCalledWith(
      'ℹ️ [CodexAdapter] Suppressed non-final assistant text item.',
      expect.objectContaining({
        phase: 'reasoning',
      })
    );
  });

  it('emits session_finalized for response_item final_answer payloads', () => {
    const adapter = new CodexAdapter();
    const safeWrite = jest.fn();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: tempRoot,
      toolUseDir: path.join(tempRoot, 'tool-use'),
      safeWrite,
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    } as any;

    adapter.handleInvocationEvent(
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          content: [{ type: 'output_text', text: 'Hi.' }],
        },
      },
      context
    );

    expect(safeWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'session_finalized',
        finalMessage: 'Hi.',
        hiddenFromConversation: false,
      })
    );
  });
});

describe('redactCodexDiagnostic', () => {
  it('redacts credentials nested in escaped MCP result text', () => {
    const diagnostic = JSON.stringify({
      type: 'item.completed',
      item: {
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, password: 'example-managed-secret' }),
            },
          ],
        },
      },
    });
    const redacted = redactCodexDiagnostic(diagnostic);
    expect(redacted).not.toContain('example-managed-secret');
    expect(redacted).toContain('[REDACTED]');
  });

  it('redacts password-like fields from streamed provider diagnostics', () => {
    expect(
      redactCodexDiagnostic(
        '{"success":true,"username":"allen@aglit.ai","password":"super-secret","token":"abc123","secret":"hidden"}'
      )
    ).toBe(
      '{"success":true,"username":"allen@aglit.ai","password":"[REDACTED]","token":"[REDACTED]","secret":"[REDACTED]"}'
    );
  });
});
