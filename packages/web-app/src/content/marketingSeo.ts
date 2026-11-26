import productIntro from '../../../host-setup-shared/src/ui/product-intro-copy.json' with { type: 'json' };

export const webMarketingHeadline = 'The control plane for the SI (Super Intelligence) era.';

export const homeMarketing = {
  title: `Aglit AI | ${webMarketingHeadline}`,
  description: productIntro.marketingDescription,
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
        sameAs: ['https://github.com/Aglit-AI', 'https://x.com/aglitai'],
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
