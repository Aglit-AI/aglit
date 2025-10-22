const apiBaseEnv =
  typeof import.meta !== 'undefined'
    ? (import.meta.env?.VITE_PUBLIC_API_BASE_URL ?? '').trim()
    : '';

const chatBaseEnv =
  typeof import.meta !== 'undefined'
    ? (import.meta.env?.VITE_PUBLIC_CHAT_BASE_URL ?? '').trim()
    : '';

export const API_BASE_URL = apiBaseEnv.length > 0 ? apiBaseEnv : 'https://app.aglit.ai/api';

export const APP_CHAT_BASE_URL = chatBaseEnv.length > 0 ? chatBaseEnv : 'https://app.aglit.ai';
