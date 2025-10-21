export const API_BASE_URL =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_PUBLIC_API_BASE_URL
    ? import.meta.env.VITE_PUBLIC_API_BASE_URL
    : 'https://app.aglit.ai/api';

export const APP_CHAT_BASE_URL =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_PUBLIC_CHAT_BASE_URL
    ? import.meta.env.VITE_PUBLIC_CHAT_BASE_URL
    : 'https://app.aglit.ai';
