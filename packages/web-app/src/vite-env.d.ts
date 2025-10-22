/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_PUBLIC_API_BASE_URL?: string;
  readonly VITE_PUBLIC_CHAT_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

