export type CustomerDownloadPlatform = 'mac-arm64' | 'mac-unconfirmed' | 'windows' | 'windows-unconfirmed' | 'unsupported';

type CustomerUserAgentData = {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{
    platformVersion?: string;
    architecture?: string;
    bitness?: string;
  }>;
};

async function detectWindowsPlatform(data?: CustomerUserAgentData): Promise<CustomerDownloadPlatform> {
  if (!data?.getHighEntropyValues) return 'windows-unconfirmed';
  let timeout: number | undefined;
  try {
    const hints = await Promise.race([
      data.getHighEntropyValues(['platformVersion', 'architecture', 'bitness']),
      new Promise<null>(resolve => { timeout = window.setTimeout(() => resolve(null), 2000); }),
    ]);
    if (!hints) return 'windows-unconfirmed';
    if (hints.architecture === 'arm') return 'unsupported';
    // Microsoft maps Windows 11 to platformVersion 13+; 0–10 identifies older Windows.
    // Missing, withheld or unknown values need confirmation rather than a guess.
    const version = typeof hints.platformVersion === 'string' && /^\d+\.\d+\.\d+$/.test(hints.platformVersion)
      ? Number(hints.platformVersion.split('.')[0]) : NaN;
    if (Number.isSafeInteger(version) && version <= 10) return 'unsupported';
    if (Number.isSafeInteger(version) && version >= 13 && hints.architecture === 'x86' && hints.bitness === '64')
      return 'windows';
  } catch { /* Client Hints may be unavailable or withheld by the browser. */ }
  finally { window.clearTimeout(timeout); }
  return 'windows-unconfirmed';
}

/** A browser hint selects presentation only; the native installer checks the host. */
export async function detectCustomerDownloadPlatform(): Promise<CustomerDownloadPlatform> {
  const agent = navigator.userAgent;
  const data = (navigator as Navigator & { userAgentData?: CustomerUserAgentData }).userAgentData;
  if (data?.platform === 'Windows' || /Windows NT/i.test(agent)) return detectWindowsPlatform(data);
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
