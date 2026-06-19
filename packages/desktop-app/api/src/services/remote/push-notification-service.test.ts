/// <reference types="jest" />
import { describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PushNotificationService } from './push-notification-service';

const createMockStorageManager = (userDataRoot: string) => {
  return {
    getFullFilePath(pathSegments: string[], options: { ensureParent?: boolean } = {}) {
      const fullPath = path.join(userDataRoot, ...pathSegments.filter(Boolean));
      if (options.ensureParent !== false) {
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      }
      return fullPath;
    },
  };
};

describe('PushNotificationService notification image resolution', () => {
  it('resolves current scoped session asset URLs for encrypted mobile notification images', () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-assets-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const proofPath = storageManager.getFullFilePath(
      ['sessions', 'session-1', 'desktop', 'display-1', 'frame.png'],
      { ensureParent: true }
    );
    fs.writeFileSync(proofPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const resolved = (service as any).resolveLocalImageSource(
      'https://device.example/session-assets/sessions/session-1/desktop/display-1/frame.png'
    );

    expect(resolved).toMatchObject({
      localPath: proofPath,
      baseOrigin: 'https://device.example',
      fileName: 'frame.png',
      mimeType: 'image/png',
    });
  });
});
