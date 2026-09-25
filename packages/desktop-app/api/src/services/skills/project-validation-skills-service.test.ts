import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { discoverProjectValidationSkills } from './project-validation-skills-service';

describe('discoverProjectValidationSkills', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-validation-skills-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('discovers colocated code CUJs and website/app/project skills', async () => {
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.mkdir(path.join(root, '.aglit', 'skills', 'websites'), { recursive: true });
    await fs.mkdir(path.join(root, '.aglit', 'skills', 'apps'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'src', 'viewer.tsx.skills.md'),
      '# Remote input CUJ\n\nClick the remote desktop and type a unique marker.\n'
    );
    await fs.writeFile(
      path.join(root, '.aglit', 'skills', 'websites', 'remote-chat.skills.md'),
      '---\nkind: website\nwebsite: console.aglit.ai\nname: Load remote chat\n---\n# Remote chat\n'
    );
    await fs.writeFile(
      path.join(root, '.aglit', 'skills', 'apps', 'ios-login.skills.md'),
      '---\nkind: app\nappId: ai.aglit.mobile\ntarget: packages/mobile-app\n---\n# Cold iOS login\n'
    );
    await fs.writeFile(path.join(root, 'project.skills.md'), '# Project smoke\n\nRun the app.\n');

    const skills = await discoverProjectValidationSkills(root);

    expect(skills).toHaveLength(4);
    expect(skills.find(skill => skill.kind === 'code')).toMatchObject({
      name: 'Remote input CUJ',
      target: 'src/viewer.tsx',
    });
    expect(skills.find(skill => skill.kind === 'website')).toMatchObject({
      website: 'console.aglit.ai',
    });
    expect(skills.find(skill => skill.kind === 'app')).toMatchObject({
      appId: 'ai.aglit.mobile',
      target: 'packages/mobile-app',
    });
    expect(skills.find(skill => skill.kind === 'project')).toBeDefined();
  });

  it('skips dependency directories and oversized files', async () => {
    await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await fs.writeFile(path.join(root, 'node_modules', 'pkg', 'hidden.skills.md'), '# Hidden\n');
    await fs.writeFile(path.join(root, 'large.skills.md'), 'x'.repeat(64 * 1024 + 1));

    await expect(discoverProjectValidationSkills(root)).resolves.toEqual([]);
  });
});
