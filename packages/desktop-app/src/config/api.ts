// API Configuration
export const API_CONFIG = {
  // Use environment variables with fallback defaults
  BASE_URL: import.meta.env.VITE_API_BASE_URL || 'http://localhost:8081',
  HOST: import.meta.env.VITE_API_HOST || 'localhost',
  PORT: import.meta.env.VITE_API_PORT || '8081',
} as const;

// Helper function to build API URLs
export const getApiUrl = (path: string = '') => {
  return `${API_CONFIG.BASE_URL}${path}`;
};
