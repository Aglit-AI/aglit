const normalizeCaptureTargetPart = (value: unknown): string => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  if (typeof value === 'string') {
    return value.trim();
  }
  return '';
};

export const buildWebRtcCaptureTargetKey = (request: {
  streamType?: string;
  displayId?: number | null;
  appId?: string;
  windowId?: string;
  streamId?: string;
  captureSpeakerAudio?: boolean;
  sendViewerMicrophoneAudio?: boolean;
  registeredDeviceId?: string;
  primaryLaptopDeviceId?: string;
}): string => {
  const streamType = normalizeCaptureTargetPart(request.streamType || 'desktop') || 'desktop';
  const displayId = normalizeCaptureTargetPart(request.displayId);
  const appId = normalizeCaptureTargetPart(request.appId);
  const windowId = normalizeCaptureTargetPart(request.windowId);
  const streamId = normalizeCaptureTargetPart(request.streamId);
  const speakerAudio = request.captureSpeakerAudio ? 'speaker:on' : 'speaker:off';
  const viewerMic = request.sendViewerMicrophoneAudio ? 'viewer-mic:on' : 'viewer-mic:off';

  if (request.registeredDeviceId && request.registeredDeviceId !== request.primaryLaptopDeviceId) {
    return JSON.stringify([
      'registered-device',
      request.primaryLaptopDeviceId,
      request.registeredDeviceId,
      ...(streamType === 'app' ? [streamType, appId, windowId, speakerAudio, viewerMic] : []),
    ]);
  }

  if (streamType === 'desktop') {
    const streamDisplayId = /^display-\d+$/i.test(streamId)
      ? streamId.slice('display-'.length)
      : '';
    return `desktop:display:${displayId || streamDisplayId || streamId || '1'}:${speakerAudio}:${viewerMic}`;
  }

  if (streamType === 'browser') {
    return `browser:${appId || 'browser'}:${windowId || streamId}:${speakerAudio}:${viewerMic}`;
  }

  return `app:${appId || 'app'}:${windowId || streamId}:${speakerAudio}:${viewerMic}`;
};
