import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  classifyApprovalImageRequirement,
  resolveSessionScopedApprovalImage,
} from './approval-image-policy';

describe('approval image policy', () => {
  it('requires screenshots for app deploys and completed form submissions', () => {
    expect(
      classifyApprovalImageRequirement({
        resolvedToolId: 'p1_terminal',
        toolReason: 'Deploy the iPhone build to TestFlight',
        approvalRequest: 'Can I deploy this app build?',
      })
    ).toBe('deployment');
    expect(
      classifyApprovalImageRequirement({
        resolvedToolId: 'p1_browser',
        toolReason: 'Submit the completed employment application form',
      })
    ).toBe('form_submission');
    expect(
      classifyApprovalImageRequirement({
        resolvedToolId: 'p1_terminal',
        toolReason: 'Inspect deployment status and logs',
      })
    ).toBeNull();
  });

  it('accepts only existing images in the exact agent session scope', () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-approval-image-'));
    const imagePath = path.join(sessionPath, 'proofs', 'app.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, 'image');
    try {
      expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/aglit-agle-agent/session-1/proofs/app.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).toBe('/session-assets/aglit-agle-agent/session-1/proofs/app.png');
      expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/other-agent/session-1/proofs/app.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).toBeNull();
      expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/aglit-agle-agent/session-1/proofs/missing.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).toBeNull();
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });
});
