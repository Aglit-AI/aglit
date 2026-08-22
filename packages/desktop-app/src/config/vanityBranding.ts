export interface VanityBrandingConfig {
  companyName: string;
  companyLogoUrl: string;
  remoteAccessAllowedEmailPatterns: string[];
}

const STATIC_VANITY_BRANDING: Record<string, VanityBrandingConfig> = {
  aglit: {
    companyName: 'Aglit AI',
    companyLogoUrl: '/remote-access/assets/company-assets/aglit/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['allen@aglit.ai'],
  },
  openai: {
    companyName: 'OpenAI',
    companyLogoUrl: '/remote-access/assets/company-assets/openai/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@openai.com'],
  },
  anthropic: {
    companyName: 'Anthropic',
    companyLogoUrl: 'https://www.anthropic.com/favicon.ico',
    remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
  },
  xai: {
    companyName: 'xAI',
    companyLogoUrl: '/remote-access/assets/company-assets/xai/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@x.ai'],
  },
  x: {
    companyName: 'xAI',
    companyLogoUrl: '/remote-access/assets/company-assets/xai/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@x.ai'],
  },
  meridian: {
    companyName: 'Meridian',
    companyLogoUrl: '/remote-access/assets/company-assets/meridian/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@meridian.ai'],
  },
  scaleai: {
    companyName: 'Scale AI',
    companyLogoUrl: '/remote-access/assets/company-assets/scaleai/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@scale.com'],
  },
  scale: {
    companyName: 'Scale AI',
    companyLogoUrl: '/remote-access/assets/company-assets/scaleai/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@scale.com'],
  },
  meta: {
    companyName: 'Meta',
    companyLogoUrl: '/remote-access/assets/company-assets/meta/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@meta.com'],
  },
  handshake: {
    companyName: 'Handshake',
    companyLogoUrl: '/remote-access/assets/company-assets/joinhandshake/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@joinhandshake.com'],
  },
  joinhandshake: {
    companyName: 'Handshake',
    companyLogoUrl: '/remote-access/assets/company-assets/joinhandshake/company-logo.png',
    remoteAccessAllowedEmailPatterns: ['*@joinhandshake.com'],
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
    normalized.endsWith('.aglit.dev') ||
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
