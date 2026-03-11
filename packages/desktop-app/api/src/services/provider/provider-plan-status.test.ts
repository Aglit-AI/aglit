/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';
import { resolveProviderPlanInfo } from './provider-plan-status';

const buildJwt = (payload: Record<string, unknown>): string => {
  const encode = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url').replace(/=/g, '');

  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.signature`;
};

describe('provider plan status detection', () => {
  let tempRoot = '';

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-plan-status-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('detects Codex paid plan from OpenAI JWT claims in auth.json', () => {
    const codexConfigDir = path.join(tempRoot, 'userData', '.codex');
    fs.mkdirSync(codexConfigDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(codexConfigDir, 'auth.json'),
      JSON.stringify(
        {
          auth_mode: 'chatgpt',
          tokens: {
            id_token: buildJwt({
              'https://api.openai.com/auth': {
                chatgpt_plan_type: 'pro',
              },
            }),
            access_token: buildJwt({
              'https://api.openai.com/auth': {
                chatgpt_plan_type: 'pro',
              },
            }),
          },
        },
        null,
        2
      ),
      'utf8'
    );

    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(codexConfigDir);

    const planInfo = resolveProviderPlanInfo('codex');
    expect(planInfo.isPaidPlan).toBe(true);
    expect(planInfo.planLabel).toBe('pro');
    expect(planInfo.priority).toBeGreaterThan(0);
  });
});
