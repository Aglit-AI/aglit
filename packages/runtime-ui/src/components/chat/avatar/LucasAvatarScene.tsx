import { AvatarScene, type AvatarSceneProps } from './AvatarScene';
import type { AvatarAsset } from './avatarPresentation';

export const LUCAS_AVATAR: AvatarAsset = {
  name: 'Lucas',
  format: 'gif',
  url: '/models/lucas-transparent-idle-v2.gif',
  mouth: { x: 52.7, y: 68.1, width: 6, height: 3 },
};

/** Default scene; alternative renderers/assets use the same AvatarScene contract. */
export function LucasAvatarScene(props: Omit<AvatarSceneProps, 'asset'> & { asset?: AvatarAsset }) {
  return <AvatarScene {...props} asset={props.asset ?? LUCAS_AVATAR} />;
}
