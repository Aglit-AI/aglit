import {
  __internal_CREDITS_ERROR_RE_SOURCE,
  __internal_extractCreditsErrorFromText,
} from './main.ts';

describe('custom_web_meshy_ai credits detection', () => {
  test('regex matches expected patterns', () => {
    const re = new RegExp(__internal_CREDITS_ERROR_RE_SOURCE, 'i');
    expect(re.test('Insufficient credits to generate this model.')).toBe(true);
    expect(re.test('You are out of credits.')).toBe(true);
    expect(re.test('Credits: 12')).toBe(false);
  });

  test('detects explicit insufficient credits lines', () => {
    const text = `
      Some header
      Insufficient credits to generate this model.
      Please upgrade your plan.
    `;
    expect(__internal_extractCreditsErrorFromText(text)).toMatch(/insufficient credits/i);
  });

  test('detects "out of credits" variants', () => {
    const text = `
      You are out of credits.
      Buy credits to continue.
    `;
    expect(__internal_extractCreditsErrorFromText(text)).toMatch(/out of credits/i);
  });

  test('returns null when credits are mentioned but no error', () => {
    const text = `
      Credits: 12
      Billing cycle: Monthly
    `;
    expect(__internal_extractCreditsErrorFromText(text)).toBeNull();
  });

  test('detects 0 credits line when CTA is present', () => {
    const text = `
      Account
      Credits 0
      Pricing
    `;
    expect(__internal_extractCreditsErrorFromText(text, { ctaPresent: true })).toMatch(/credits/i);
  });
});
