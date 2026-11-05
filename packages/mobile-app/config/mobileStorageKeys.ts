import { DEFAULT_PUBLIC_API_BASE_URL } from '@aglit-ai/public-api-client';
import { API_BASE_URL } from './mobileRuntimeConfig';
import { mobileStorageKey } from './mobileStorageScope';

export const scopedMobileStorageKey = (name: string) => mobileStorageKey(name, API_BASE_URL, DEFAULT_PUBLIC_API_BASE_URL);

export const REFRESH_TOKEN_STORAGE_KEY = scopedMobileStorageKey('aglit_refresh_token_secure');
export const USER_EMAIL_STORAGE_KEY = scopedMobileStorageKey('aglit_user_email');
export const PUSH_TOKEN_STORAGE_KEY = scopedMobileStorageKey('aglit_push_token');
export const OAUTH_PROVIDER_STORAGE_KEY = scopedMobileStorageKey('aglit_oauth_provider');
export const PUBLIC_SESSION_ID_STORAGE_KEY = scopedMobileStorageKey('aglit_public_session_id');
export const CSRF_TOKEN_STORAGE_KEY = scopedMobileStorageKey('aglit_csrf_token');
export const REMOTE_SESSION_TOKEN_STORAGE_KEY = scopedMobileStorageKey('aglit_remote_session_token');
export const REMOTE_SESSION_ID_STORAGE_KEY = scopedMobileStorageKey('aglit_remote_session_id');
export const REMOTE_SESSION_MAP_STORAGE_KEY = scopedMobileStorageKey('aglit_remote_session_by_device');
export const ACTIVE_REMOTE_DEVICE_STORAGE_KEY = scopedMobileStorageKey('aglit_active_remote_device_id');
export const ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY = scopedMobileStorageKey('aglit_active_remote_chat_target_v1');
export const SIGNING_KEYS_STORAGE_KEY = scopedMobileStorageKey('aglit_signing_keys');
export const ENCRYPTION_KEYS_STORAGE_KEY = scopedMobileStorageKey('aglit_encryption_keys');
export const CLIENT_INSTANCE_STORAGE_KEY = scopedMobileStorageKey('aglit_client_instance_id');
export const X_OAUTH_REQUEST_STORAGE_KEY = scopedMobileStorageKey('aglit_x_oauth_request');
