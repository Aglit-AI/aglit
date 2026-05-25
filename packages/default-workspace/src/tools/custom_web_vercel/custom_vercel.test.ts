import { parseVercelDeploymentUrl } from './actions/generated/impl';

describe('custom_web_vercel helpers', () => {
  it('extracts the deployed vercel.app URL from CLI output', () => {
    const url = parseVercelDeploymentUrl(
      'Vercel CLI 41.0.0\nInspect: https://vercel.com/acme/app/abc123\nPreview: https://app-git-main-acme.vercel.app'
    );

    expect(url).toBe('https://app-git-main-acme.vercel.app');
  });

  it('prefers the last deployment URL over inspect URLs', () => {
    const url = parseVercelDeploymentUrl(
      'Queued...',
      'Inspect: https://vercel.com/acme/app/abc123\nProduction: https://app-prod.vercel.app.'
    );

    expect(url).toBe('https://app-prod.vercel.app');
  });

  it('returns undefined when output has no deployment URL', () => {
    expect(parseVercelDeploymentUrl('Error: Login required', '')).toBeUndefined();
  });
});
