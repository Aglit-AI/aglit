export type ManagementFavicon = 'pipelines' | 'teams';

/** Small, self-contained icons stay available on both sign-in and app pages. */
const icons: Record<ManagementFavicon, string> = {
  pipelines: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#ecfdf5"/><g stroke="#064e3b" stroke-width="1.5" stroke-linejoin="round"><path d="M7 13h3V9h5V7h8v3h3v10h-3v4H12v-2H8v-4H5v-4h2Z" fill="#4ade80"/><path d="M11 19h12v3H12Z" fill="#22c55e" stroke="none"/><path d="M4 14h8v3h3v3H7v-2H4Z" fill="#bbf7d0"/><path d="M19 10h6v8h-6Z" fill="#fff"/><path d="M23 12h2v4h-2Z" fill="#064e3b" stroke="none"/><path d="M23 18h7v4h-7Z" fill="#fb923c"/></g></svg>',
  teams: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#eff6ff"/><g fill="#60a5fa"><circle cx="7.5" cy="12" r="3.5"/><circle cx="24.5" cy="12" r="3.5"/><path d="M2 24v-3a5.5 5.5 0 0 1 11 0v3Zm17 0v-3a5.5 5.5 0 0 1 11 0v3Z"/></g><circle cx="16" cy="10.5" r="4.5" fill="#059669" stroke="#eff6ff" stroke-width="2"/><path d="M8 27v-5a8 8 0 0 1 16 0v5Z" fill="#059669" stroke="#eff6ff" stroke-width="2" stroke-linejoin="round"/></svg>',
};

export function managementFaviconLink(icon?: ManagementFavicon): string {
  return icon ? `<link rel="icon" type="image/svg+xml" sizes="any" href="data:image/svg+xml,${encodeURIComponent(icons[icon])}">` : '';
}
