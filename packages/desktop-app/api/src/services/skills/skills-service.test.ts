import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

import {
  materializeCodexValidationSkills,
  materializeCodexValidationSkillsAsync,
} from './skills-service';

describe('materializeCodexValidationSkills', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-skills-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('registers colocated CUJs as compact native Codex SKILL.md packages', () => {
    const projectRoot = path.join(root, 'project');
    const sourceDirectory = path.join(projectRoot, 'src');
    const codexSkillsDirectory = path.join(root, 'codex-home', 'skills');
    fs.mkdirSync(sourceDirectory, { recursive: true });
    expect(spawnSync('git', ['init', '-q'], { cwd: projectRoot }).status).toBe(0);
    fs.writeFileSync(
      path.join(sourceDirectory, 'viewer.ts.skills.md'),
      '---\nname: Control remote input\ndescription: Click and type in the real stream.\n---\n# Remote input\n\nRun the production CUJ.\n',
      'utf8'
    );

    const records = materializeCodexValidationSkills({
      projectRoot,
      codexSkillsDirectory,
    });

    expect(records).toHaveLength(1);
    const nativeDirectories = fs
      .readdirSync(codexSkillsDirectory)
      .filter(name => name.startsWith('aglit-cuj-'));
    expect(nativeDirectories).toHaveLength(1);
    const nativeSkill = fs.readFileSync(
      path.join(codexSkillsDirectory, nativeDirectories[0]!, 'SKILL.md'),
      'utf8'
    );
    expect(nativeSkill).toContain('name: aglit-cuj-control-remote-input-');
    expect(nativeSkill).toContain(
      'description: "Mandatory CUJ: Click and type in the real stream."'
    );
    expect(nativeSkill).toContain('`src/viewer.ts`');
    expect(nativeSkill).toContain('Read the full source contract at `src/viewer.ts.skills.md`');
  });

  it('does not recursively inspect a non-repository working directory', () => {
    const projectRoot = path.join(root, 'broad-working-directory');
    const codexSkillsDirectory = path.join(root, 'codex-home', 'skills');
    fs.mkdirSync(path.join(projectRoot, 'Library', 'Caches', 'large-tree'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(projectRoot, 'Library', 'Caches', 'large-tree', 'ignored.skills.md'),
      '# Must not be scanned\n',
      'utf8'
    );

    const records = materializeCodexValidationSkills({ projectRoot, codexSkillsDirectory });

    expect(records).toEqual([]);
  });

  it('replaces only generated CUJ skills and preserves native system skills', () => {
    const projectRoot = path.join(root, 'project');
    const codexSkillsDirectory = path.join(root, 'codex-home', 'skills');
    fs.mkdirSync(projectRoot, { recursive: true });
    fs.mkdirSync(path.join(codexSkillsDirectory, '.system', 'imagegen'), { recursive: true });
    fs.mkdirSync(path.join(codexSkillsDirectory, 'aglit-cuj-stale'), { recursive: true });
    fs.writeFileSync(
      path.join(codexSkillsDirectory, '.system', 'imagegen', 'SKILL.md'),
      'system skill',
      'utf8'
    );

    materializeCodexValidationSkills({ projectRoot, codexSkillsDirectory });

    expect(fs.existsSync(path.join(codexSkillsDirectory, '.system', 'imagegen', 'SKILL.md'))).toBe(
      true
    );
    expect(fs.existsSync(path.join(codexSkillsDirectory, 'aglit-cuj-stale'))).toBe(false);
  });

  it('materializes the same CUJ catalog without blocking on synchronous Git discovery', async () => {
    const projectRoot = path.join(root, 'async-project');
    const sourceDirectory = path.join(projectRoot, 'src');
    const codexSkillsDirectory = path.join(root, 'async-codex-home', 'skills');
    fs.mkdirSync(sourceDirectory, { recursive: true });
    expect(spawnSync('git', ['init', '-q'], { cwd: projectRoot }).status).toBe(0);
    fs.writeFileSync(
      path.join(sourceDirectory, 'chat.ts.skills.md'),
      '# Keep chat responsive\n\nVerify a real reply while another stream remains healthy.\n',
      'utf8'
    );

    const records = await materializeCodexValidationSkillsAsync({
      projectRoot,
      codexSkillsDirectory,
    });

    expect(records).toHaveLength(1);
    const nativeDirectory = fs
      .readdirSync(codexSkillsDirectory)
      .find(name => name.startsWith('aglit-cuj-keep-chat-responsive-'));
    expect(nativeDirectory).toBeDefined();
    expect(
      fs.readFileSync(path.join(codexSkillsDirectory, nativeDirectory!, 'SKILL.md'), 'utf8')
    ).toContain('src/chat.ts.skills.md');
  });
});
