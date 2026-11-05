/** Only these first-party web origins may perform production account ceremonies. */
export const ACCOUNT_PASSKEY_WEB_ORIGINS = [
  'https://aglit.ai', 'https://app.aglit.ai', 'https://console.aglit.ai',
] as const;
export const ACCOUNT_PASSKEY_RP_ID = 'aglit.ai';
