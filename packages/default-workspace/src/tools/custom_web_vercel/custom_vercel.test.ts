import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildVercelDeployArgs,
  parseVercelDeploymentUrl,
  resolveVercelCliCredentials,
} from './actions/generated/impl';

describe('custom_web_vercel helpers', () => {
  const originalVercelToken = process.env.VERCEL_TOKEN;
  const originalAglitVercelToken = process.env.AGLIT_VERCEL_TOKEN;

  beforeEach(() => {
    delete process.env.VERCEL_TOKEN;
    delete process.env.AGLIT_VERCEL_TOKEN;
  });

  afterAll(() => {
    if (originalVercelToken === undefined) {
      delete process.env.VERCEL_TOKEN;
    } else {
      process.env.VERCEL_TOKEN = originalVercelToken;
    }
    if (originalAglitVercelToken === undefined) {
      delete process.env.AGLIT_VERCEL_TOKEN;
    } else {
      process.env.AGLIT_VERCEL_TOKEN = originalAglitVercelToken;
    }
  });

  it('extracts the deployed vercel.app URL from CLI output', () => {
    const url = parseVercelDeploymentUrl(
      'Vercel CLI 41.0.0\nInspect: https://vercel.com/acme/app/abc123\nPreview: https://app-git-main-acme.vercel.app'
    );

    expect(url).toBe('https://app-git-main-acme.vercel.app');
  });

  it('prefers the last deployment URL over inspect URLs', () => {
    const url = parseVercelDeploymentUrl(
      'Queued...',
      'Inspect: https://vercel.com/acme/app/abc123\nProduction: https://app-prod.vercel.app.'
    );

    expect(url).toBe('https://app-prod.vercel.app');
  });

  it('returns undefined when output has no deployment URL', () => {
    expect(parseVercelDeploymentUrl('Error: Login required', '')).toBeUndefined();
  });

  it('uses production deploys when public verification text is expected', () => {
    expect(buildVercelDeployArgs({ expectedText: 'public marker' }, '/tmp/canary')).toEqual([
      'deploy',
      '/tmp/canary',
      '--yes',
      '--name',
      'canary',
      '--prod',
    ]);
  });

  it('allows callers to explicitly keep preview deploys', () => {
    expect(
      buildVercelDeployArgs({ expectedText: 'preview marker', prod: false }, '/tmp/canary')
    ).toEqual(['deploy', '/tmp/canary', '--yes', '--name', 'canary']);
  });

  it('uses a configured Vercel token for non-interactive deploys', () => {
    process.env.AGLIT_VERCEL_TOKEN = 'test-vercel-token';

    expect(buildVercelDeployArgs({}, '/tmp/canary')).toEqual([
      'deploy',
      '/tmp/canary',
      '--yes',
      '--name',
      'canary',
      '--token',
      'test-vercel-token',
    ]);
  });

  it('passes a sanitized project name for long disposable project paths', () => {
    expect(
      buildVercelDeployArgs(
        {},
        '/tmp/Vercel Canary Aglit---Vercel---Canary Mac 20260526T042815Z With A Very Long Directory Name'
      )
    ).toEqual([
      'deploy',
      '/tmp/Vercel Canary Aglit---Vercel---Canary Mac 20260526T042815Z With A Very Long Directory Name',
      '--yes',
      '--name',
      'vercel-canary-aglit-vercel-canary-mac-20260526t042815z-with-a-very-long-director',
    ]);
  });

  it('can reuse an existing macOS Vercel CLI login token without exposing it in env', () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-vercel-auth-'));
    const authDir = path.join(tempHome, 'Library', 'Application Support', 'com.vercel.cli');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(
      path.join(authDir, 'auth.json'),
      JSON.stringify({ token: 'stored-vercel-token' })
    );

    expect(resolveVercelCliCredentials({ HOME: tempHome }, 'darwin')).toEqual({
      token: 'stored-vercel-token',
      source: 'vercel_cli_auth_file',
      authPath: path.join(authDir, 'auth.json'),
    });
  });

  it('checks XDG-style Vercel CLI auth paths on macOS too', () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-vercel-auth-xdg-'));
    const authDir = path.join(tempHome, '.local', 'share', 'com.vercel.cli');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'auth.json'), JSON.stringify({ token: 'xdg-token' }));

    expect(resolveVercelCliCredentials({ HOME: tempHome }, 'darwin')).toEqual({
      token: 'xdg-token',
      source: 'vercel_cli_auth_file',
      authPath: path.join(authDir, 'auth.json'),
    });
  });

  it('can derive macOS Vercel CLI auth from the desktop app user data path', () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-vercel-auth-user-data-'));
    const authDir = path.join(tempHome, 'Library', 'Application Support', 'com.vercel.cli');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'auth.json'), JSON.stringify({ token: 'user-data-token' }));

    expect(
      resolveVercelCliCredentials(
        {
          AGLIT_USER_DATA_PATH: path.join(tempHome, 'Library', 'Application Support', 'Aglit AI'),
        },
        'darwin'
      )
    ).toEqual({
      token: 'user-data-token',
      source: 'vercel_cli_auth_file',
      authPath: path.join(authDir, 'auth.json'),
    });
  });
});
