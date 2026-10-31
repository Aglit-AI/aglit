export interface VanityBrandingConfig {
  companyName: string;
  companyLogoUrl: string;
  remoteAccessAllowedEmailPatterns: string[];
}

const STATIC_VANITY_BRANDING: Record<string, VanityBrandingConfig> = {
  aglit: {
    companyName: 'Aglit AI',
    companyLogoUrl: '/remote-access/assets/company-assets/aglit/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  openai: {
    companyName: 'OpenAI',
    companyLogoUrl: '/remote-access/assets/company-assets/openai/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  anthropic: {
    companyName: 'Anthropic',
    companyLogoUrl: 'https://www.anthropic.com/favicon.ico',
    remoteAccessAllowedEmailPatterns: [],
  },
  xai: {
    companyName: 'xAI',
    companyLogoUrl: '/remote-access/assets/company-assets/xai/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  x: {
    companyName: 'xAI',
    companyLogoUrl: '/remote-access/assets/company-assets/xai/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  meridian: {
    companyName: 'Meridian',
    companyLogoUrl: '/remote-access/assets/company-assets/meridian/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  scaleai: {
    companyName: 'Scale AI',
    companyLogoUrl: '/remote-access/assets/company-assets/scaleai/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  scale: {
    companyName: 'Scale AI',
    companyLogoUrl: '/remote-access/assets/company-assets/scaleai/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  meta: {
    companyName: 'Meta',
    companyLogoUrl: '/remote-access/assets/company-assets/meta/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  handshake: {
    companyName: 'Handshake',
    companyLogoUrl: '/remote-access/assets/company-assets/joinhandshake/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
  joinhandshake: {
    companyName: 'Handshake',
    companyLogoUrl: '/remote-access/assets/company-assets/joinhandshake/company-logo.png',
    remoteAccessAllowedEmailPatterns: [],
  },
};

const extractVanityToken = (hostname: string): string | null => {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (
    normalized.endsWith('.aglit.ai') ||
    normalized.endsWith('.aglit.test') ||
    normalized.endsWith('.aglit.app') ||
    normalized.endsWith('.localhost')
  ) {
    const [token] = normalized.split('.');
    return token || null;
  }
  return null;
};

export const getVanityBrandingForHostname = (
  hostname: string | null | undefined
): VanityBrandingConfig | null => {
  if (typeof hostname !== 'string') {
    return null;
  }
  const token = extractVanityToken(hostname);
  if (!token) {
    return null;
  }
  return STATIC_VANITY_BRANDING[token] ?? null;
};
