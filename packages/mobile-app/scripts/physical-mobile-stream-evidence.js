#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SCHEMA_VERSION = 1;
const DEFAULT_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const ORIENTATIONS = ['portrait', 'landscapeLeft', 'landscapeRight'];
const QUADRANTS = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'];
const PLATFORMS = ['ios', 'android'];
const IMAGE_PATTERN = /\.(png|jpe?g|webp)$/i;

class PhysicalMobileStreamEvidenceError extends Error {
  constructor(message, failures = []) {
    super(message);
    this.name = 'PhysicalMobileStreamEvidenceError';
    this.failures = failures;
  }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function resolveEvidencePath(manifestPath, value) {
  if (!isNonEmptyString(value)) return null;
  return path.isAbsolute(value) ? value : path.resolve(path.dirname(manifestPath), value);
}

function requireArtifact(manifestPath, value, label, failures, { image = false } = {}) {
  if (!isNonEmptyString(value)) {
    failures.push(`${label} is required`);
    return;
  }
  if (image && !IMAGE_PATTERN.test(value)) {
    failures.push(`${label} must be a PNG, JPEG, or WebP image`);
  }
  const resolved = resolveEvidencePath(manifestPath, value);
  if (!resolved || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    failures.push(`${label} does not exist: ${value}`);
    return;
  }
  if (fs.statSync(resolved).size === 0) {
    failures.push(`${label} is empty: ${value}`);
  }
}

function requireTrue(value, label, failures) {
  if (value !== true) failures.push(`${label} must be true`);
}

function validateDevice(platform, device, manifestPath, failures) {
  const label = `devices.${platform}`;
  if (!device || typeof device !== 'object') {
    failures.push(`${label} is required`);
    return;
  }

  requireTrue(device.physical, `${label}.physical`, failures);
  requireTrue(device.authenticated, `${label}.authenticated`, failures);
  if (!isNonEmptyString(device.deviceId)) failures.push(`${label}.deviceId is required`);
  if (device.appId !== 'ai.aglit.mobile') {
    failures.push(`${label}.appId must equal ai.aglit.mobile`);
  }

  const track = device.connectedLiveTrack;
  if (!track || typeof track !== 'object') {
    failures.push(`${label}.connectedLiveTrack is required`);
  } else {
    if (track.state !== 'connected') {
      failures.push(`${label}.connectedLiveTrack.state must equal connected`);
    }
    if (track.fallback !== false) {
      failures.push(`${label}.connectedLiveTrack.fallback must equal false`);
    }
    requireArtifact(
      manifestPath,
      track.evidencePath,
      `${label}.connectedLiveTrack.evidencePath`,
      failures
    );
  }

  for (const orientation of ORIENTATIONS) {
    const layout = device.layouts?.[orientation];
    const layoutLabel = `${label}.layouts.${orientation}`;
    if (!layout || typeof layout !== 'object') {
      failures.push(`${layoutLabel} is required`);
      continue;
    }
    requireTrue(layout.fullDesktopContained, `${layoutLabel}.fullDesktopContained`, failures);
    requireTrue(layout.consistentBlackBackground, `${layoutLabel}.consistentBlackBackground`, failures);
    requireTrue(layout.actionRailsSafe, `${layoutLabel}.actionRailsSafe`, failures);
    requireArtifact(manifestPath, layout.screenshotPath, `${layoutLabel}.screenshotPath`, failures, {
      image: true,
    });
  }

  const taps = device.input?.tapQuadrants;
  if (!Array.isArray(taps)) {
    failures.push(`${label}.input.tapQuadrants must be an array`);
  } else {
    for (const quadrant of QUADRANTS) {
      if (!taps.includes(quadrant)) {
        failures.push(`${label}.input.tapQuadrants must include ${quadrant}`);
      }
    }
  }

  const keyboard = device.input?.keyboard;
  requireTrue(keyboard?.dispatched, `${label}.input.keyboard.dispatched`, failures);
  if (!isNonEmptyString(keyboard?.text)) {
    failures.push(`${label}.input.keyboard.text is required`);
  }
  requireArtifact(
    manifestPath,
    keyboard?.evidencePath,
    `${label}.input.keyboard.evidencePath`,
    failures
  );

  const pinch = device.input?.pinchCancellation;
  requireTrue(
    pinch?.remoteMouseLatchReleased,
    `${label}.input.pinchCancellation.remoteMouseLatchReleased`,
    failures
  );
  requireArtifact(
    manifestPath,
    pinch?.evidencePath,
    `${label}.input.pinchCancellation.evidencePath`,
    failures
  );

  const rotation = device.input?.rotation;
  requireTrue(
    rotation?.fullscreenPreserved,
    `${label}.input.rotation.fullscreenPreserved`,
    failures
  );
  requireTrue(rotation?.sessionPreserved, `${label}.input.rotation.sessionPreserved`, failures);
  requireArtifact(
    manifestPath,
    rotation?.evidencePath,
    `${label}.input.rotation.evidencePath`,
    failures
  );

  requireArtifact(
    manifestPath,
    device.runtimeEvidencePath,
    `${label}.runtimeEvidencePath`,
    failures
  );
  requireArtifact(
    manifestPath,
    device.inputDispatchEvidencePath,
    `${label}.inputDispatchEvidencePath`,
    failures
  );
}

function validatePhysicalMobileStreamEvidence({
  manifestPath,
  now = Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  expectedGitCommit,
} = {}) {
  if (!isNonEmptyString(manifestPath)) {
    throw new PhysicalMobileStreamEvidenceError(
      'Physical mobile stream evidence manifest path is required.',
      ['Set AGLIT_PHYSICAL_MOBILE_STREAM_EVIDENCE to the manifest path.']
    );
  }

  const resolvedManifestPath = path.resolve(manifestPath);
  if (!fs.existsSync(resolvedManifestPath)) {
    throw new PhysicalMobileStreamEvidenceError(
      `Physical mobile stream evidence manifest not found: ${resolvedManifestPath}`,
      [`Create the evidence manifest after testing both physical devices.`]
    );
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(resolvedManifestPath, 'utf8'));
  } catch (error) {
    throw new PhysicalMobileStreamEvidenceError(
      `Physical mobile stream evidence manifest is invalid JSON: ${resolvedManifestPath}`,
      [error instanceof Error ? error.message : String(error)]
    );
  }

  const failures = [];
  if (manifest.schemaVersion !== SCHEMA_VERSION) {
    failures.push(`schemaVersion must equal ${SCHEMA_VERSION}`);
  }
  const capturedAt = Date.parse(manifest.capturedAt);
  if (!Number.isFinite(capturedAt)) {
    failures.push('capturedAt must be an ISO timestamp');
  } else if (capturedAt > now + 60_000) {
    failures.push('capturedAt cannot be in the future');
  } else if (now - capturedAt > maxAgeMs) {
    failures.push(`evidence is older than ${Math.round(maxAgeMs / 3_600_000)} hours`);
  }
  if (!isNonEmptyString(manifest.sessionId)) failures.push('sessionId is required');
  if (!isNonEmptyString(manifest.workspaceId)) failures.push('workspaceId is required');
  if (!isNonEmptyString(manifest.streamId)) failures.push('streamId is required');
  requireTrue(manifest.authenticatedProductPath, 'authenticatedProductPath', failures);
  if (expectedGitCommit && manifest.gitCommit !== expectedGitCommit) {
    failures.push(`gitCommit must match current HEAD (${expectedGitCommit})`);
  } else if (!isNonEmptyString(manifest.gitCommit)) {
    failures.push('gitCommit is required');
  }

  for (const platform of PLATFORMS) {
    validateDevice(platform, manifest.devices?.[platform], resolvedManifestPath, failures);
  }

  if (failures.length > 0) {
    throw new PhysicalMobileStreamEvidenceError(
      `Physical mobile stream E2E evidence rejected (${failures.length} failure${failures.length === 1 ? '' : 's'}).`,
      failures
    );
  }

  return {
    manifestPath: resolvedManifestPath,
    capturedAt: manifest.capturedAt,
    gitCommit: manifest.gitCommit,
    sessionId: manifest.sessionId,
    deviceIds: {
      ios: manifest.devices.ios.deviceId,
      android: manifest.devices.android.deviceId,
    },
  };
}

function formatEvidenceError(error) {
  if (!(error instanceof PhysicalMobileStreamEvidenceError)) {
    return error instanceof Error ? error.message : String(error);
  }
  return [error.message, ...error.failures.map(item => `- ${item}`)].join('\n');
}

function requirePhysicalMobileStreamEvidenceForRelease({
  repoRoot,
  env = process.env,
  now = Date.now(),
} = {}) {
  const root = path.resolve(repoRoot || path.join(__dirname, '..', '..', '..'));
  const manifestPath =
    env.AGLIT_PHYSICAL_MOBILE_STREAM_EVIDENCE ||
    path.join(root, 'release-proof', 'physical-mobile-stream-e2e.json');
  let expectedGitCommit;
  try {
    expectedGitCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new PhysicalMobileStreamEvidenceError('Cannot resolve the release git commit.', [
      error instanceof Error ? error.message : String(error),
    ]);
  }
  return validatePhysicalMobileStreamEvidence({
    manifestPath,
    now,
    expectedGitCommit,
  });
}

module.exports = {
  DEFAULT_MAX_AGE_MS,
  ORIENTATIONS,
  PLATFORMS,
  QUADRANTS,
  PhysicalMobileStreamEvidenceError,
  formatEvidenceError,
  requirePhysicalMobileStreamEvidenceForRelease,
  validatePhysicalMobileStreamEvidence,
};
