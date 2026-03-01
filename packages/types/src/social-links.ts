export type SocialLinkKey = 'discord' | 'reddit' | 'tiktok' | 'instagram' | 'youtube';

export interface SocialLink {
  key: SocialLinkKey;
  label: string;
  url: string;
}

export const SOCIAL_LINKS: readonly SocialLink[] = [
  {
    key: 'discord',
    label: 'Discord',
    url: 'https://discord.gg/sfPek8Rccu',
  },
  {
    key: 'reddit',
    label: 'Reddit',
    url: 'https://www.reddit.com/r/aglit/',
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    url: 'https://www.tiktok.com/@aglit.ai',
  },
  {
    key: 'instagram',
    label: 'Instagram',
    url: 'https://www.instagram.com/aglit.ai/',
  },
  {
    key: 'youtube',
    label: 'YouTube',
    url: 'https://www.youtube.com/@aglit-ai',
  },
] as const;
