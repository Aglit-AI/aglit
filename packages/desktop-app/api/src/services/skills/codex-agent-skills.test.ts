import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { materializeCodexAgentSkills, splitSavedSkillRecipes } from './codex-agent-skills';
import { ROOT_COMPLETION_PROOF_SKILL } from '@aglit-ai/root-workspace';
import type { GlobalSkillRecord } from './global-skills-service';

const sharedSkill = (agentIds: string[]): GlobalSkillRecord => ({
  id: 'shared-workflow',
  name: 'Shared lookup',
  description: 'Use for repeatable lookups.',
  kind: 'website',
  website: 'https://example.com',
  tags: [],
  content: 'Confirm fresh results.',
  actions: [
    {
      id: 'lookup',
      name: 'lookup',
      description: 'Submit one item.',
      content: 'Replace then verify the input.',
      tags: [],
    },
  ],
  agentIds,
  createdAt: '',
  updatedAt: '',
});

describe('native saved skill discovery', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-saved-skills-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  const stored = (text: string) => ({ text, updatedAt: '', sizeBytes: Buffer.byteLength(text) });

  it('preserves nested instructions and code while splitting independent recipes', () => {
    const recipes = splitSavedSkillRecipes(
      '# Lookup\nUse for lookups.\n## Verify\nCheck it.\n```sh\n# not a recipe\necho ok\n```\n# Export\nUse for export.'
    );
    expect(recipes.map(recipe => recipe.title)).toEqual(['Lookup', 'Export']);
    expect(recipes[0].body).toContain('## Verify\nCheck it.');
    expect(recipes[0].body).toContain('# not a recipe');
  });

  it('discovers appended Codex packages under their own name and trigger description', () => {
    const recipes = splitSavedSkillRecipes(
      '# Existing\nOriginal recipe.\n\n---\nname: colorado-license-verification\ndescription: Verify Colorado tax IDs.\n---\n# Workflow\nFill and capture.\n\n---\nname: export-sheet\ndescription: Export evidence.\n---\n# Steps\nKeep images.'
    );
    expect(recipes.map(recipe => recipe.title)).toEqual([
      'Existing',
      'colorado-license-verification',
      'export-sheet',
    ]);
    expect(recipes[1].body).toBe('Verify Colorado tax IDs.\n\n# Workflow\nFill and capture.');
    expect(recipes[2].body).toContain('# Steps');
  });

  it('makes a saved method available in fresh sessions and refreshes changes without rewriting unchanged files', async () => {
    const input = {
      agentId: 'agle',
      stored: stored('# Lookup\nUse for lookups.\n\nVerify input.'),
      globalSkills: [],
    };
    const a = path.join(root, 'session-a');
    const b = path.join(root, 'session-b');
    const [name] = await materializeCodexAgentSkills({ ...input, codexSkillsDirectory: a });
    await materializeCodexAgentSkills({ ...input, codexSkillsDirectory: b });
    const skill = path.join(a, name, 'SKILL.md');
    expect(fs.readFileSync(skill, 'utf8')).toEqual(
      fs.readFileSync(path.join(b, name, 'SKILL.md'), 'utf8')
    );
    const before = fs.statSync(skill).mtimeMs;
    await materializeCodexAgentSkills({ ...input, codexSkillsDirectory: a });
    expect(fs.statSync(skill).mtimeMs).toBe(before);
    await materializeCodexAgentSkills({
      ...input,
      stored: stored('# Lookup\nUse for lookups.\n\nVerify fresh response.'),
      codexSkillsDirectory: a,
    });
    expect(fs.readFileSync(skill, 'utf8')).toContain('Verify fresh response.');
  });

  it('exposes only assigned shared skills with on-demand action files and removes revoked skills', async () => {
    const names = await materializeCodexAgentSkills({
      agentId: 'agle',
      stored: null,
      globalSkills: [sharedSkill(['milly'])],
      codexSkillsDirectory: root,
    });
    expect(names).toEqual([]);
    const [name] = await materializeCodexAgentSkills({
      agentId: 'agle',
      stored: null,
      globalSkills: [sharedSkill(['agle'])],
      codexSkillsDirectory: root,
    });
    expect(fs.readFileSync(path.join(root, name, 'SKILL.md'), 'utf8')).toContain('(actions/0.md)');
    expect(fs.readFileSync(path.join(root, name, 'actions/0.md'), 'utf8')).toContain(
      'Replace then verify'
    );
    fs.mkdirSync(path.join(root, '.system'));
    fs.mkdirSync(path.join(root, 'custom-skill'));
    await materializeCodexAgentSkills({
      agentId: 'agle',
      stored: null,
      globalSkills: [],
      codexSkillsDirectory: root,
    });
    expect(fs.existsSync(path.join(root, name))).toBe(false);
    expect(fs.existsSync(path.join(root, '.system'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'custom-skill'))).toBe(true);
  });

  it('materializes the shipped completion skill and resolves every version link', async () => {
    const [name] = await materializeCodexAgentSkills({
      agentId: 'agle',
      stored: null,
      codexSkillsDirectory: root,
      globalSkills: [
        { ...ROOT_COMPLETION_PROOF_SKILL, agentIds: ['agle'], createdAt: '', updatedAt: '' },
      ],
    });
    const directory = path.join(root, name);
    const files = [
      'SKILL.md',
      ...ROOT_COMPLETION_PROOF_SKILL.actions.map((_, index) => `actions/${index}.md`),
    ];
    for (const file of files) {
      const content = fs.readFileSync(path.join(directory, file), 'utf8');
      for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
        if (/^https?:/.test(match[1])) continue;
        expect(fs.existsSync(path.resolve(directory, path.dirname(file), match[1]))).toBe(true);
      }
    }
    expect(fs.readFileSync(path.join(directory, 'actions/0.md'), 'utf8')).toContain(
      'For reading use the inspected original file.'
    );
  });

  it('replaces generated symlinks without modifying their target', async () => {
    const input = {
      agentId: 'agle',
      stored: stored('# Lookup\nUse for lookups.'),
      globalSkills: [],
      codexSkillsDirectory: root,
    };
    const [name] = await materializeCodexAgentSkills(input);
    const target = path.join(root, 'native-skill');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'Do not replace');
    fs.rmSync(path.join(root, name), { recursive: true });
    fs.symlinkSync(target, path.join(root, name), 'dir');
    await materializeCodexAgentSkills(input);
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('Do not replace');
    expect(fs.lstatSync(path.join(root, name)).isSymbolicLink()).toBe(false);
    fs.symlinkSync(target, path.join(root, name, 'actions'), 'dir');
    await materializeCodexAgentSkills(input);
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('Do not replace');
    expect(fs.existsSync(path.join(root, name, 'actions'))).toBe(false);
  });
});
