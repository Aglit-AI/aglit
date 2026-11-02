export declare function createDesktopOAuthState(provider: 'google' | 'facebook', port: string, nonce: string): string;
export declare function desktopOAuthCallbackTarget(href: string): string | null;
