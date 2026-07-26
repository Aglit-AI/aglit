import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from '@jest/globals';

import { MAX_TASK_IMAGE_BYTES, resolveTaskImageAttachments } from './task-image-context';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=',
  'base64'
);

const roots: string[] = [];

const createStorage = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-image-context-'));
  roots.push(root);
  return {
    root,
    storageManager: {
      getFullFilePath: (segments: string[], options?: { ensureParent?: boolean }) => {
        const target = path.join(root, ...segments);
        if (options?.ensureParent) fs.mkdirSync(path.dirname(target), { recursive: true });
        return target;
      },
    } as any,
  };
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('resolveTaskImageAttachments', () => {
  test('preserves an existing image only from the current agent session', () => {
    const { root, storageManager } = createStorage();
    const imagePath = path.join(
      root,
      'agents',
      'agent-1',
      'sessions',
      'session-1',
      'proofs',
      'bug.png'
    );
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, PNG_BYTES);

    const [attachment] = resolveTaskImageAttachments({
      images: [
        {
          imageAssetUri: '/session-assets/agent-1/session-1/proofs/bug.png',
          name: 'bug.png',
          mimeType: 'image/png',
        },
      ],
      storageManager,
      contextAgentId: 'agent-1',
      contextSessionId: 'session-1',
    });

    expect(attachment).toMatchObject({
      imageAssetUri: '/session-assets/agent-1/session-1/proofs/bug.png',
      agentId: 'agent-1',
      sessionId: 'session-1',
      mimeType: 'image/png',
      sizeBytes: PNG_BYTES.length,
    });

    expect(() =>
      resolveTaskImageAttachments({
        images: [{ imageAssetUri: '/session-assets/agent-1/session-1/proofs/bug.png' }],
        storageManager,
        contextAgentId: 'other-agent',
        contextSessionId: 'session-1',
      })
    ).toThrow('outside the current authenticated agent session');
  });

  test('materializes a bounded data URL into a dedicated scoped asset session', () => {
    const { root, storageManager } = createStorage();
    const [attachment] = resolveTaskImageAttachments({
      images: [
        {
          dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}`,
          name: 'proposal.png',
        },
      ],
      storageManager,
      contextAgentId: 'agent-1',
    });

    expect(attachment.imageAssetUri).toMatch(
      /^\/session-assets\/agent-1\/task-media-[^/]+\/task-images\/[^/]+\.png$/
    );
    expect(attachment.sessionId).toMatch(/^task-media-/);
    expect(
      fs.existsSync(
        path.join(
          root,
          'agents',
          'agent-1',
          'sessions',
          attachment.sessionId,
          'task-images',
          path.basename(attachment.imageAssetUri)
        )
      )
    ).toBe(true);
  });

  test('rejects images above the persisted asset size limit', () => {
    const { storageManager } = createStorage();
    const oversized = Buffer.alloc(MAX_TASK_IMAGE_BYTES + 1);
    PNG_BYTES.copy(oversized, 0, 0, 8);

    expect(() =>
      resolveTaskImageAttachments({
        images: [{ dataUrl: `data:image/png;base64,${oversized.toString('base64')}` }],
        storageManager,
        contextAgentId: 'agent-1',
      })
    ).toThrow(String(MAX_TASK_IMAGE_BYTES));
  });
});
