import { AvatarScene, type AvatarSceneProps } from './AvatarScene';
import { STORYBOOK_AVATAR_PRESETS, type AvatarAsset } from './avatarPresentation';

export const LUCAS_AVATAR: AvatarAsset = { ...STORYBOOK_AVATAR_PRESETS[0] };

/** Default scene; alternative renderers/assets use the same AvatarScene contract. */
export function LucasAvatarScene(props: Omit<AvatarSceneProps, 'asset'> & { asset?: AvatarAsset }) {
  return <AvatarScene {...props} asset={props.asset ?? LUCAS_AVATAR} />;
}
