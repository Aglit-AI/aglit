import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSheetShareType, resolveSignedInRequesterEmail } from './sharing';

describe('Google Sheets sharing type', () => {
  it('shares with a named requester by default', () => {
    expect(resolveSheetShareType(undefined, 'requester@example.com')).toBe('user');
  });

  it('requires an explicit choice before anyone-readable sharing', () => {
    expect(() => resolveSheetShareType(undefined, '')).toThrow('emailAddress or an explicit');
    expect(() => resolveSheetShareType('publik', '')).toThrow('valid sharing type');
    expect(resolveSheetShareType('anyone', '')).toBe('anyone');
  });
});

describe('signed in requester sharing', () => {
  const writeConfig = (config: unknown) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sheets-sharing-'));
    const directory = path.join(root, 'agents', 'milly', 'sessions', 'session-1');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'session-config.json'), JSON.stringify(config));
    return {
      root,
      env: {
        AGLIT_USER_DATA_PATH: root,
        AGLIT_AGENT_ID: 'milly',
        AGLIT_SESSION_ID: 'session-1',
      },
    };
  };

  it('uses the authenticated requester rather than the Google account owner', () => {
    const { root, env } = writeConfig({
      userInitiated: true,
      remoteAuth: { userEmail: 'Allen@Aglit.AI' },
    });
    try {
      expect(resolveSignedInRequesterEmail(env)).toBe('allen@aglit.ai');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses the requester propagated to an employee task', () => {
    const { root, env } = writeConfig({ requestedByEmail: 'owner@example.com' });
    try {
      expect(resolveSignedInRequesterEmail(env)).toBe('owner@example.com');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not share for an untrusted or missing requester', () => {
    const { root, env } = writeConfig({
      userInitiated: false,
      remoteAuth: { userEmail: 'untrusted@example.com' },
    });
    try {
      expect(resolveSignedInRequesterEmail(env)).toBe('');
      expect(resolveSignedInRequesterEmail({ ...env, AGLIT_AGENT_ID: '../milly' })).toBe('');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
