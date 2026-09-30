/** Arizona portal behavior observed in the demo tax-ID workflow. */
export const ARIZONA_LICENSE_LOOKUP_SKILL = {
  id: 'demo_arizona_license_lookup',
  name: 'Arizona TPT license verification',
  description:
    'Check AZTaxes TPT licenses and recover public-verifier redirects and visible security challenges.',
  kind: 'website',
  website: 'https://www.aztaxes.gov/',
  tags: ['arizona', 'AZ', 'aztaxes', 'TPT', 'license', 'verification'],
  content: [
    'Start from the official AZTaxes home page and inspect its current License Verification route in one owned tab. A direct verifier URL can redirect to Business User Login. If it does, inspect the homepage navigation and try the visible public verification entry once before concluding that a login is required.',
    'Handle any visible turnstile or challenge through supported browser or desktop actions and observe whether it completes. A disabled submit button alone is not a license result. Use p1_passwords only for a configured credential for the expected Arizona site; never reuse a Google password on AZTaxes or invent access.',
    'If the official route still requires unavailable authorization, capture the redirect or login page for each unresolved ID and label it unverified. Do not claim the ID was submitted or invalid. Continue independent state checks while the manager reviews the access blocker.',
  ].join('\n\n'),
  actions: [
    {
      id: 'recover_verifier',
      name: 'Recover verifier',
      description: 'Find the current public Arizona license-verification entry',
      content:
        'Inspect homepage navigation after a login redirect; attempt the visible public entry and handle any observed challenge.',
      tags: ['login', 'redirect', 'turnstile'],
    },
  ],
} as const;
