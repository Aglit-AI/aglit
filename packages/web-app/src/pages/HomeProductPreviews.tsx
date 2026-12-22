import liveDesktop from '../../../store-screenshots/images/captures/mac/live-desktop.webp';

type ProductPreviewImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

/** A real capture of the Console; see packages/store-screenshots/README.md. */
export const HERO_PREVIEW: ProductPreviewImage = {
  src: liveDesktop,
  alt: 'The Aglit Console showing a Mac’s live desktop with an app design open, the message box on top and recent chats along the bottom.',
  width: 1920,
  height: 993,
};

export function ProductPreview({image, priority = false}: {image: ProductPreviewImage; priority?: boolean}) {
  return (
    <figure className="home-product-preview">
      <img src={image.src} alt={image.alt} width={image.width} height={image.height}
        loading={priority ? 'eager' : 'lazy'} fetchPriority={priority ? 'high' : 'auto'} decoding="async" />
    </figure>
  );
}
