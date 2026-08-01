import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import sharp from 'sharp';

import {
  classifyApprovalImageRequirement,
  hasCanonicalApprovalPreview,
  hasRequiredApprovalVisualContext,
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

  it('recognizes exact browser and desktop action previews', () => {
    expect(
      hasCanonicalApprovalPreview({
        resolvedToolId: 'p1_browser',
        action: 'click',
        streamId: 'browser-stream',
        tabId: 'tab-1',
      })
    ).toBe(true);
    expect(
      hasCanonicalApprovalPreview({
        resolvedToolId: 'p1_desktop',
        action: 'type',
        streamId: 'desktop-stream',
        windowId: 'window-1',
      })
    ).toBe(true);
    expect(
      hasCanonicalApprovalPreview({
        resolvedToolId: 'p1_browser',
        action: 'click',
        streamId: 'browser-stream',
      })
    ).toBe(false);
    expect(
      hasCanonicalApprovalPreview({
        resolvedToolId: 'p1_terminal',
        action: 'type',
        streamId: 'terminal-stream',
        windowId: 'terminal-1',
      })
    ).toBe(false);
  });

  it('requires explicit images for deploys and opaque approvals', () => {
    expect(
      hasRequiredApprovalVisualContext({
        requirement: null,
        hasCanonicalPreview: true,
        approvalImage: null,
      })
    ).toBe(true);
    expect(
      hasRequiredApprovalVisualContext({
        requirement: 'deployment',
        hasCanonicalPreview: true,
        approvalImage: null,
      })
    ).toBe(false);
    expect(
      hasRequiredApprovalVisualContext({
        requirement: null,
        hasCanonicalPreview: false,
        approvalImage: null,
      })
    ).toBe(false);
    expect(
      hasRequiredApprovalVisualContext({
        requirement: 'form_submission',
        hasCanonicalPreview: false,
        approvalImage: '/session-assets/agent/session/proof.png',
      })
    ).toBe(true);
  });

  it('accepts only recent nonblank images in the exact agent session scope', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-approval-image-'));
    const imagePath = path.join(sessionPath, 'proofs', 'app.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 3,
        background: { r: 220, g: 80, b: 40 },
      },
    })
      .composite([
        {
          input: await sharp({
            create: {
              width: 24,
              height: 24,
              channels: 3,
              background: { r: 20, g: 40, b: 220 },
            },
          })
            .png()
            .toBuffer(),
          left: 20,
          top: 20,
        },
      ])
      .png()
      .toFile(imagePath);
    const blankImagePath = path.join(sessionPath, 'proofs', 'blank.png');
    await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toFile(blankImagePath);
    try {
      await expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/aglit-agle-agent/session-1/proofs/app.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).resolves.toBe('/session-assets/aglit-agle-agent/session-1/proofs/app.png');
      await expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/other-agent/session-1/proofs/app.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).resolves.toBeNull();
      await expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/aglit-agle-agent/session-1/proofs/missing.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).resolves.toBeNull();
      await expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/aglit-agle-agent/session-1/proofs/blank.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).resolves.toBeNull();
      await expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/sessions/session-1/proofs/app.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
        })
      ).resolves.toBeNull();
      await expect(
        resolveSessionScopedApprovalImage({
          imageAssetUri: '/session-assets/aglit-agle-agent/session-1/proofs/app.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          sessionPath,
          now: Date.now() + 31 * 60 * 1000,
        })
      ).resolves.toBeNull();
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });
});
