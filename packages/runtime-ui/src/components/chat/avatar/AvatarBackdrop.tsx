import { SecureImage } from '../../shared/SecureMedia';
import { avatarAssetSource } from './avatarAssets';
import type { StorybookSettings } from './avatarPresentation';

/** One continuous authenticated scene behind the avatar and stream thumbnails. */
export function AvatarBackdrop({ background }: { background: StorybookSettings['background'] }) {
  return <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden" style={{ backgroundColor: background.color }}>
    {background.url && <SecureImage className="h-full w-full object-cover object-bottom" src={avatarAssetSource(background.url)} alt="" />}
  </div>;
}
