// API Configuration
export const API_CONFIG = {
  // Check for injected base URL (public chat pages), then env vars, then defaults
  BASE_URL: (window as any).__API_BASE_URL__ ?? import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8081',
  HOST: import.meta.env.VITE_API_HOST || 'localhost',
  PORT: import.meta.env.VITE_API_PORT || '8081',
} as const;

// Helper function to build API URLs
export const getApiUrl = (path: string = '') => {
  return `${API_CONFIG.BASE_URL}${path}`;
};
