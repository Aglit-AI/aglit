export type WebRtcPlaybackMode = 'video' | 'frame-hybrid' | 'frames-only';

const readPreferFramesOverride = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('aglitPreferFrames') === '1') {
      return true;
    }
  } catch {
    // Ignore malformed URLs in embedded hosts.
  }
  try {
    return window.localStorage?.getItem('aglit.preferFrameDisplay') === '1';
  } catch {
    return false;
  }
};

export const detectConstrainedVideoPlaybackBrowser = (): boolean => {
  if (typeof navigator === 'undefined') {
    return true;
  }
  if (readPreferFramesOverride()) {
    return true;
  }
  const userAgent = navigator.userAgent.toLowerCase();
  return /tesla|qtcarbrowser|samsungbrowser\/[\d.]+.*tv|smart-tv|netcast|web0s|tizen|hbbtv/i.test(
    userAgent
  );
};

export const hasWebRtcPeerConnectionSupport = (): boolean =>
  typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';

export const probeMediaStreamVideoElementSupport = (): boolean => {
  if (typeof document === 'undefined') {
    return false;
  }
  try {
    const video = document.createElement('video');
    return 'srcObject' in video;
  } catch {
    return false;
  }
};

export const resolveWebRtcPlaybackMode = (): WebRtcPlaybackMode => {
  if (!hasWebRtcPeerConnectionSupport()) {
    return 'frames-only';
  }
  if (detectConstrainedVideoPlaybackBrowser() || !probeMediaStreamVideoElementSupport()) {
    return 'frame-hybrid';
  }
  return 'video';
};

export const shouldPreferFrameDisplay = (): boolean =>
  resolveWebRtcPlaybackMode() === 'frame-hybrid';
