export type CustomerDownloadPlatform = 'ios' | 'android' | 'mac-arm64' | 'mac-unconfirmed' | 'windows' | 'windows-unconfirmed' | 'unsupported';

type CustomerPlatformHints = {
  platformVersion?: string;
  architecture?: string;
  bitness?: string;
};

type CustomerUserAgentData = {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<CustomerPlatformHints>;
};

async function readPlatformHints(data?: CustomerUserAgentData): Promise<CustomerPlatformHints | null> {
  if (!data?.getHighEntropyValues) return null;
  let timeout: number | undefined;
  try {
    return await Promise.race([
      data.getHighEntropyValues(['platformVersion', 'architecture', 'bitness']),
      new Promise<null>(resolve => { timeout = window.setTimeout(() => resolve(null), 2000); }),
    ]);
  } catch { return null; /* Client Hints may be unavailable or withheld by the browser. */ }
  finally { window.clearTimeout(timeout); }
}

async function detectWindowsPlatform(data?: CustomerUserAgentData): Promise<CustomerDownloadPlatform> {
  const hints = await readPlatformHints(data);
  if (!hints) return 'windows-unconfirmed';
  if (hints.architecture === 'arm') return 'unsupported';
  // Microsoft maps Windows 11 to platformVersion 13+; 0–10 identifies older Windows.
  // Missing, withheld or unknown values keep the download disabled.
  const version = typeof hints.platformVersion === 'string' && /^\d+\.\d+\.\d+$/.test(hints.platformVersion)
    ? Number(hints.platformVersion.split('.')[0]) : NaN;
  if (Number.isSafeInteger(version) && version <= 10) return 'unsupported';
  if (Number.isSafeInteger(version) && version >= 13 && hints.architecture === 'x86' && hints.bitness === '64')
    return 'windows';
  return 'windows-unconfirmed';
}

/** A browser hint selects presentation only; the native installer checks the host. */
export async function detectCustomerDownloadPlatform(): Promise<CustomerDownloadPlatform> {
  const agent = navigator.userAgent;
  const data = (navigator as Navigator & { userAgentData?: CustomerUserAgentData }).userAgentData;
  if (/iPhone|iPad|iPod/i.test(agent) ||
      (navigator.maxTouchPoints > 1 && navigator.platform === 'MacIntel')) return 'ios';
  if (/Android/i.test(agent) || data?.platform === 'Android') return 'android';
  if (data?.platform && !['Windows', 'macOS'].includes(data.platform)) return 'unsupported';
  if (data?.platform === 'Windows' || (!data?.platform && /Windows NT/i.test(agent))) return detectWindowsPlatform(data);
  if (data?.platform !== 'macOS' && !/Macintosh|Mac OS X/i.test(agent)) return 'unsupported';
  const hints = await readPlatformHints(data);
  if (hints?.architecture === 'arm' && hints.bitness === '64') return 'mac-arm64';
  if (hints?.architecture === 'x86' || hints?.bitness === '32') return 'unsupported';
  // Mac browsers commonly report Intel in their user agent even on Apple silicon.
  // A masked/unavailable GPU hint stays unknown instead of excluding a supported Mac.
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (gl) {
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : '';
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      // WebKit reports generic "Apple GPU" even on Intel Macs; it is not a chip hint.
      if (/\bApple M\d+\b/i.test(renderer)) return 'mac-arm64';
      if (/Intel|AMD|Radeon|NVIDIA/i.test(renderer)) return 'unsupported';
    }
  } catch { /* Privacy settings can hide architecture; keep the download disabled. */ }
  return 'mac-unconfirmed';
}
