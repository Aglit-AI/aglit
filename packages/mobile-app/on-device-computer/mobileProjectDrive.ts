import { MOBILE_DEEP_LINK_SCHEME } from '../config/mobileAppIdentity';

export const mobileDriveName = MOBILE_DEEP_LINK_SCHEME === 'aglit-ai-dev' || MOBILE_DEEP_LINK_SCHEME === 'aglit-ai-staging'
  ? MOBILE_DEEP_LINK_SCHEME : 'aglit-ai';
export const MOBILE_PROJECT_DRIVE = '/home/mobile/' + mobileDriveName;
