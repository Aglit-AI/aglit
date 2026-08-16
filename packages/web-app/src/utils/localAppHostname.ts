const normalizeHostname = (hostname: string): string =>
  hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

export const matchesConfiguredLocalAppHostname = (
  hostname: string,
  configuredHostname: string
): boolean => {
  const normalizedConfiguredHostname = normalizeHostname(configuredHostname);
  return (
    normalizedConfiguredHostname.length > 0 &&
    normalizeHostname(hostname) === normalizedConfiguredHostname
  );
};
