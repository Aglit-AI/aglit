import {
  buildReleaseAssetUrl,
  parseGitHubUsername,
  parsePrUrl,
  resolveAssetPaths,
} from './actions/generated/common';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('custom_web_github helpers', () => {
  it('extracts PR URL from gh output', () => {
    const url = parsePrUrl(
      'Creating pull request for feature branch into main in owner/repo\nhttps://github.com/owner/repo/pull/123',
      ''
    );
    expect(url).toBe('https://github.com/owner/repo/pull/123');
  });

  it('extracts GitHub username from auth status output', () => {
    const username = parseGitHubUsername('', 'Logged in to github.com as octocat (GH_TOKEN)');
    expect(username).toBe('octocat');
  });

  it('builds deterministic release asset URLs', () => {
    const url = buildReleaseAssetUrl(
      'https://github.com/Aglit-AI/monorepo',
      'aglit-proof-20260315',
      'ui-proof.png'
    );
    expect(url).toBe(
      'https://github.com/Aglit-AI/monorepo/releases/download/aglit-proof-20260315/ui-proof.png'
    );
  });

  it('resolves existing asset paths and reports missing files', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-github-test-'));
    const existing = path.join(tempDir, 'proof.png');
    fs.writeFileSync(existing, 'ok', 'utf8');

    const result = resolveAssetPaths(['proof.png', 'missing.mov'], tempDir);

    expect(result.resolved).toEqual([existing]);
    expect(result.missing).toEqual(['missing.mov']);

    fs.rmSync(tempDir, { recursive: true, force: true });
  });
});
