export const MOBILE_CATEGORIES = ['Mobile', 'Automation', 'QA'] as const;

export type MobileCategory = (typeof MOBILE_CATEGORIES)[number];

export const IOS_SIMULATOR_BUNDLE_ID = 'com.apple.iphonesimulator';
export const ANDROID_EMULATOR_BUNDLE_ID = 'com.google.AndroidEmu';
export const IPHONE_MIRRORING_BUNDLE_ID = 'com.apple.iphonemirroring';
export const IPHONE_MIRRORING_APP_NAME = 'iPhone Mirroring';

export const DEFAULT_IOS_DEVICE_FALLBACKS = [
  'iPhone 15 Pro',
  'iPhone 15',
  'iPhone 14 Pro',
  'iPhone 14',
  'iPhone SE (3rd generation)',
] as const;

export const DEFAULT_LOG_DURATION_SECONDS = 120;

export const SCRIPT_ACTIONS = [
  'launchApp',
  'tap',
  'type',
  'swipe',
  'wait',
  'screenshot',
  'logs',
] as const;

export type ScriptAction = (typeof SCRIPT_ACTIONS)[number];
