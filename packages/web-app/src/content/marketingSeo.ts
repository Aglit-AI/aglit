import productIntro from '../../../host-setup-shared/src/ui/product-intro-copy.json' with { type: 'json' };

export const webMarketingHeadline = 'The control plane for the SI era.';

export const homeMarketing = {
  title: 'Aglit AI | Run AI agents on your Mac or Windows PC',
  description: productIntro.marketingDescription,
};

export const docsMarketing = {
  path: '/docs/',
  title: 'Install Aglit AI on Mac or Windows | CLI setup guide',
  description:
    'Install Aglit on an Apple silicon Mac or Windows x64 PC, connect your phone, and find CLI commands for managing devices and shared projects.',
};

export const downloadMarketing = {
  path: '/download/',
  title: 'Download Aglit AI for Mac, Windows, iOS & Android',
  description:
    'Set up Aglit on a Mac or Windows PC, or get the iOS or Android app to watch and control agent work from your phone.',
};

export function buildHomeStructuredData(origin: string) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        name: 'Aglit AI Inc.',
        url: origin,
        logo: `${origin}/logo.png`,
        sameAs: ['https://github.com/Aglit-AI', 'https://x.com/aglitai', 'https://www.youtube.com/@aglit-ai'],
      },
      {
        '@type': 'WebSite',
        name: 'Aglit AI',
        url: `${origin}/`,
        description: homeMarketing.description,
      },
      {
        '@type': 'SoftwareApplication',
        name: 'Aglit AI',
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'macOS, Windows, iOS, Android',
        description: homeMarketing.description,
        url: `${origin}/`,
        downloadUrl: `${origin}${downloadMarketing.path}`,
        publisher: {
          '@type': 'Organization',
          name: 'Aglit AI Inc.',
        },
      },
    ],
  };
}
