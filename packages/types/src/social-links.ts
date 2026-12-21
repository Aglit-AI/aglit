export type SocialLinkKey = 'github' | 'discord' | 'reddit' | 'tiktok' | 'instagram' | 'youtube';

export interface SocialLink {
  key: SocialLinkKey;
  label: string;
  url: string;
}

// Public source repository. Placeholder name until the open-source repo is created.
export const AGLIT_SOURCE_REPO_URL = 'https://github.com/Aglit-AI/monorepo';

export const SOCIAL_LINKS: readonly SocialLink[] = [
  {
    key: 'github',
    label: 'GitHub',
    url: AGLIT_SOURCE_REPO_URL,
  },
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
