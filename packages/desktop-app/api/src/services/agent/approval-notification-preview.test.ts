import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import sharp from 'sharp';

import {
  createApprovalNotificationPreview,
  renderApprovalNotificationSvg,
} from './approval-notification-preview';

describe('createApprovalNotificationPreview', () => {
  it('shows both the pending command and reason in the same preview', () => {
    const svg = renderApprovalNotificationSvg({
      agentName: 'Agle',
      displayName: 'Terminal',
      actionLabel: 'Type',
      approvalRequest: 'Can I run this command?',
      toolReason: 'Checking the release',
      toolArgs: 'Action: type — Command: pnpm deploy:testflight',
      hasVisual: false,
    });

    expect(svg).toContain('Checking the release');
    expect(svg).toContain('pnpm deploy:testflight');
    expect(svg).toContain('TOOL REQUEST');
    expect(svg).not.toContain('>Approve<');
  });

  it('renders the canonical approval request as a notification-ready image', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-preview-'));
    try {
      const uri = await createApprovalNotificationPreview({
        agentId: 'aglit-agle-agent',
        sessionId: 'session-1',
        sessionPath,
        toolExecutionId: 'tool-1',
        agentName: 'Agle',
        displayName: 'Terminal',
        actionLabel: 'Deploy',
        approvalRequest: 'Can I deploy the new mobile app?',
        toolReason: 'Publishing the verified build to TestFlight',
      });

      expect(uri).toBe(
        '/session-assets/aglit-agle-agent/session-1/approval-notifications/approval-tool-1.png'
      );
      const outputPath = path.join(sessionPath, 'approval-notifications', 'approval-tool-1.png');
      const metadata = await sharp(outputPath).metadata();
      expect(metadata).toMatchObject({ width: 1200, height: 675, format: 'png' });
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('embeds an exact-session visual frame in the approval card', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-preview-frame-'));
    try {
      const frameDirectory = path.join(sessionPath, 'live-streams', 'browser');
      fs.mkdirSync(frameDirectory, { recursive: true });
      await sharp({
        create: { width: 500, height: 400, channels: 3, background: '#ef4444' },
      })
        .png()
        .toFile(path.join(frameDirectory, 'before.png'));

      const uri = await createApprovalNotificationPreview({
        agentId: 'root-agent',
        sessionId: 'session-2',
        sessionPath,
        toolExecutionId: 'tool-2',
        agentName: 'Agle',
        displayName: 'Browser',
        actionLabel: 'Click',
        approvalRequest: 'Can I submit this form?',
        sourceImageAssetUri: '/session-assets/root-agent/session-2/live-streams/browser/before.png',
      });

      expect(uri).toContain('/approval-notifications/approval-tool-2.png');
      const outputPath = path.join(sessionPath, 'approval-notifications', 'approval-tool-2.png');
      const { data, info } = await sharp(outputPath)
        .extract({ left: 20, top: 200, width: 200, height: 200 })
        .raw()
        .toBuffer({ resolveWithObject: true });
      const red = data.filter((_value, index) => index % info.channels === 0);
      expect(red.reduce((sum, value) => sum + value, 0) / red.length).toBeGreaterThan(150);
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });
});
