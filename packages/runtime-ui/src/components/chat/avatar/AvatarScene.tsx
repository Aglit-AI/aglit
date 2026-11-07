import type { AvatarAsset, StorybookSettings } from './avatarPresentation';
import { StorybookStage } from './StorybookStage';

/** Shared renderer contract. URLs use the normal authenticated asset resolver. */
export interface AvatarSceneProps {
  asset: AvatarAsset;
  background?: StorybookSettings['background'];
  actions?: StorybookSettings['actions'];
  activeAction?: StorybookSettings['activeAction'];
  speaking: boolean;
  listening: boolean;
  /** Actual pending assistant work; never just an open voice session. */
  processing?: boolean;
  /** Latest user text receipt/submission, in epoch milliseconds. */
  inputActivityAt?: number;
  /** Output speech amplitude, normalized 0–1; null uses the speech envelope. */
  audioLevel?: number | null;
}

export function AvatarScene({ asset, background = { color: '#d8dfd5' }, speaking, listening, audioLevel = null, actions = [], activeAction, processing = false, inputActivityAt }: AvatarSceneProps) {
  return <StorybookStage
    settings={{ version: 1, avatar: asset, background, actions, activeAction }}
    speaking={speaking}
    listening={listening}
    audioLevel={audioLevel}
    processing={processing}
    inputActivityAt={inputActivityAt}
  />;
}
