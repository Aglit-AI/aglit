export type CustomerDownloadPlatform = 'mac-arm64' | 'mac-unconfirmed' | 'windows' | 'unsupported';

/** A browser hint selects presentation only; the native installer checks the host. */
export function detectCustomerDownloadPlatform(): CustomerDownloadPlatform {
  const agent = navigator.userAgent;
  if (/Windows NT/i.test(agent)) return 'windows';
  if (!/Macintosh|Mac OS X/i.test(agent) || /iPhone|iPad|iPod/i.test(agent) ||
      (navigator.maxTouchPoints > 1 && navigator.platform === 'MacIntel')) return 'unsupported';
  // Mac browsers commonly report Intel in their user agent even on Apple silicon.
  // A masked/unavailable GPU hint stays unknown instead of excluding a supported Mac.
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (gl) {
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : '';
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      if (/Apple (?:M\d|GPU)/i.test(renderer)) return 'mac-arm64';
      if (/Intel|AMD|Radeon|NVIDIA/i.test(renderer)) return 'unsupported';
    }
  } catch { /* Privacy settings can hide architecture; ask for chip confirmation. */ }
  return 'mac-unconfirmed';
}
