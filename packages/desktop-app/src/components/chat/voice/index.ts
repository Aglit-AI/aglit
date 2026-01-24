export { VoiceChatContainer } from './VoiceChatContainer';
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
/** @deprecated Use VoiceChatContainer instead */
export { VoiceChatContainer as AvatarModeContainer } from './VoiceChatContainer';
