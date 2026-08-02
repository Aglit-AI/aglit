'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  validatePhysicalMobileStreamEvidence,
} = require('./physical-mobile-stream-evidence');

function writeArtifact(root, relativePath, content = 'proof') {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return relativePath;
}

function createDevice(root, platform) {
  const prefix = platform;
  const artifact = name => writeArtifact(root, `${prefix}/${name}`);
  return {
    physical: true,
    deviceId: `${platform}-physical-device`,
    appId: 'ai.aglit.mobile',
    authenticated: true,
    connectedLiveTrack: {
      state: 'connected',
      fallback: false,
      evidencePath: artifact('live-track.json'),
    },
    layouts: {
      portrait: {
        fullDesktopContained: true,
        consistentBlackBackground: true,
        actionRailsSafe: true,
        screenshotPath: artifact('portrait.png'),
      },
      landscapeLeft: {
        fullDesktopContained: true,
        consistentBlackBackground: true,
        actionRailsSafe: true,
        screenshotPath: artifact('landscape-left.png'),
      },
      landscapeRight: {
        fullDesktopContained: true,
        consistentBlackBackground: true,
        actionRailsSafe: true,
        screenshotPath: artifact('landscape-right.png'),
      },
    },
    input: {
      tapQuadrants: ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'],
      keyboard: {
        dispatched: true,
        text: `${platform}-keyboard`,
        evidencePath: artifact('keyboard.json'),
      },
      pinchCancellation: {
        remoteMouseLatchReleased: true,
        evidencePath: artifact('pinch-cancel.json'),
      },
      rotation: {
        fullscreenPreserved: true,
        sessionPreserved: true,
        evidencePath: artifact('rotation.json'),
      },
    },
    runtimeEvidencePath: artifact('runtime.json'),
    inputDispatchEvidencePath: artifact('input-dispatch.json'),
  };
}

function createManifest(root) {
  const manifestPath = path.join(root, 'physical-mobile-stream-e2e.json');
  const manifest = {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    gitCommit: 'commit-under-test',
    workspaceId: 'workspace-under-test',
    sessionId: 'session-under-test',
    streamId: 'stream-under-test',
    authenticatedProductPath: true,
    devices: {
      ios: createDevice(root, 'ios'),
      android: createDevice(root, 'android'),
    },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { manifest, manifestPath };
}

test('accepts a complete physical iPhone and Android evidence matrix', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mobile-evidence-'));
  const { manifestPath } = createManifest(root);
  const result = validatePhysicalMobileStreamEvidence({
    manifestPath,
    expectedGitCommit: 'commit-under-test',
  });
  assert.equal(result.sessionId, 'session-under-test');
  assert.deepEqual(result.deviceIds, {
    ios: 'ios-physical-device',
    android: 'android-physical-device',
  });
});

test('rejects fallback tracks and an incomplete orientation matrix', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mobile-evidence-'));
  const { manifest, manifestPath } = createManifest(root);
  manifest.devices.android.connectedLiveTrack.fallback = true;
  delete manifest.devices.android.layouts.landscapeRight;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  assert.throws(
    () =>
      validatePhysicalMobileStreamEvidence({
        manifestPath,
        expectedGitCommit: 'commit-under-test',
      }),
    error => {
      assert.match(error.message, /evidence rejected/);
      assert(error.failures.some(item => item.includes('fallback must equal false')));
      assert(error.failures.some(item => item.includes('layouts.landscapeRight is required')));
      return true;
    }
  );
});
