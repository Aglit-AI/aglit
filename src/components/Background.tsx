import React from 'react';

interface BackgroundProps {
  className?: string;
}

export function Background({ className = "" }: BackgroundProps) {
  return (
    <div className={`pattern-wrapper absolute inset-0 -z-10 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <picture className="pattern-background block w-full h-full">
        <source type="image/webp" media="(min-width: 1024px) and (orientation: landscape)"
          srcSet="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-desktop-landscape-1920.webp 1x, https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-desktop-landscape-3840.webp 2x" />
        <source type="image/webp" media="(min-width: 1024px) and (orientation: portrait)"
          srcSet="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-desktop-portrait-1080.webp 1x, https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-desktop-portrait-2160.webp 2x" />
        <source type="image/webp" media="(min-width: 768px) and (orientation: landscape)"
          srcSet="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-tablet-landscape-1024.webp 1x, https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-tablet-landscape-2048.webp 2x" />
        <source type="image/webp" media="(min-width: 768px) and (orientation: portrait)"
          srcSet="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-tablet-portrait-768.webp 1x, https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-tablet-portrait-1536.webp 2x" />
        <source type="image/webp" media="(orientation: portrait)"
          srcSet="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-mobile-portrait-440.webp 1x, https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-mobile-portrait-880.webp 2x" />
        <source type="image/webp" media="(orientation: landscape)"
          srcSet="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-mobile-landscape-956.webp 1x, https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-mobile-landscape-1912.webp 2x" />
        <source media="(min-width: 1024px)"
          srcSet="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-desktop-fallback.png" />
        <img className="pattern-background-image block w-full h-full object-cover"
          src="https://a16z.com/wp-content/themes/a16z/assets/images/homepage-v2/bg-mobile-fallback.png" alt="" aria-hidden="true" loading="eager" decoding="async" />
      </picture>
    </div>
  );
}
