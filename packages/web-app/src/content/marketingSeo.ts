import productIntro from '../../../host-setup-shared/src/ui/product-intro-copy.json' with { type: 'json' };

export const webMarketingHeadline = 'The control plane for the SI era.';

export const homeMarketing = {
  title: 'Aglit AI | Run AI agents on Mac and Windows with the CLI',
  description: productIntro.marketingDescription,
};

export const docsMarketing = {
  path: '/docs/',
  title: 'Aglit CLI setup guide for Mac and Windows | Aglit AI',
  description:
    'Install the Aglit CLI with Terminal or PowerShell, check device status, connect your phone and manage shared projects on Mac and Windows.',
};

export const downloadMarketing = {
  path: '/download/',
  label: 'CLI commands and mobile apps',
  title: 'Install Aglit CLI on Mac or Windows | iOS and Android apps',
  description:
    'Copy the Aglit CLI command for an Apple silicon Mac or Windows x64 PC. Get the iPhone, iPad or Android app to control your computer from your phone.',
};

export const cliSetup = {
  href: '/docs/#initialize-a-device',
  label: 'CLI setup guide for Mac and Windows',
  mac: 'On an Apple silicon Mac, press Command + Space, type Terminal and press Return. Paste the command and press Return.',
  windows: 'On a Windows x64 PC, open Start and search for PowerShell. Open it as your regular user, paste the command and press Enter.',
  check: 'Keep the window open during setup. Run aglit status to check the connection or aglit init to resume setup.',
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
        sameAs: ['https://github.com/Aglit-AI', 'https://www.youtube.com/@aglit-ai'],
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
