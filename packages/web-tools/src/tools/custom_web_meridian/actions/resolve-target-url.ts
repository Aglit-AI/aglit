type MeridianAction = 'open' | 'login' | 'download';

export const resolveTargetUrl = (action: MeridianAction, baseUrl: string): string => {
  if (action === 'login') return `${baseUrl}/login`;
  return baseUrl;
};
