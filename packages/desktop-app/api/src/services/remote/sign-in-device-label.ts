export function usableSignInDeviceLabel(value?: string | null): string | null {
  const label = typeof value === 'string' ? value.trim() : '';
  return label && !/^(?:unknown|remote) device$|^remote-device:|^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(label)
    ? label : null;
}

export function inferSignInClientLabel(userAgent?: string | null): string | null {
  const value = userAgent ?? '';
  if (/\bAglit-Mobile\b/i.test(value)) return 'Aglit Mobile';
  if (/;\s*wv\b/i.test(value)) return 'Android';
  const browser = /\bEdg(?:A|iOS)?\//i.test(value) ? 'Microsoft Edge'
    : /\bOPR\//i.test(value) ? 'Opera'
    : /\bSamsungBrowser\//i.test(value) ? 'Samsung Internet'
    : /\b(?:Firefox|FxiOS)\//i.test(value) ? 'Mozilla Firefox'
    : /\b(?:Chrome|CriOS)\//i.test(value) ? 'Google Chrome'
    : /\bVersion\/\S+.*\bSafari\//i.test(value) ? 'Safari'
    : null;
  return browser ? `Aglit Browser · ${browser}` : null;
}

export function resolveSignInDeviceLabel(metadata: {
  deviceLabel?: string | null;
  userAgent?: string | null;
  userAgentSummary?: string | null;
}, previous?: string | null): string | null {
  return usableSignInDeviceLabel(metadata.deviceLabel)
    ?? usableSignInDeviceLabel(previous)
    ?? inferSignInClientLabel(metadata.userAgent)
    ?? usableSignInDeviceLabel(metadata.userAgentSummary);
}
