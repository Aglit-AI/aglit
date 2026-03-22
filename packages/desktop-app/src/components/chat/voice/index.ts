export { VoiceChat } from './VoiceChatContainer';
export { AvatarScene } from './AvatarScene';
export { VRMAvatar, preloadVRM, getCachedVRM, clearVRMCache } from './VRMAvatar';
export { useAvatarController } from './useAvatarController';
export {
  VoiceWaveButton,
  getStoredAudioDevice,
  storeAudioDevice,
  getStoredAudioOutputDevice,
  storeAudioOutputDevice,
} from './VoiceWaveButton';

// Backwards compatibility
/** @deprecated Use VoiceChat instead */
export { VoiceChat as AvatarModeContainer } from './VoiceChatContainer';
