/** Versioned mobile setup disclosure. Native code owns acceptance; links are fixed first-party URLs. */
export const mobileComputerTerms = {
  version: 'aglit-mobile-computer-2026-10-29-v1',
  documents: [
    { id: 'terms', label: 'Terms of Service', url: 'https://aglit.ai/terms/' },
    { id: 'privacy', label: 'Privacy Policy', url: 'https://aglit.ai/privacy/' },
  ],
} as const;
