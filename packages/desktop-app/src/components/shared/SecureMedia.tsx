/**
 * Secure media components for loading images and videos with request signing.
 *
 * In remote session mode with 2FA enabled, all requests must be signed.
 * For browser-initiated requests like <img> and <video> that can't add headers,
 * we sign the URL by appending query parameters.
 *
 * These components handle the async signing transparently.
 */

import { useEffect, useState, ImgHTMLAttributes, VideoHTMLAttributes, useRef } from 'react';

import { signUrl, urlNeedsSigning } from '../../utils/requestSigning';

// ============================================================================
// SecureImage
// ============================================================================

export interface SecureImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  /** The image source URL to sign and load */
  src: string | undefined;
  /** Optional fallback to show while signing/loading */
  fallback?: React.ReactNode;
  /** Optional callback when the signed URL is ready */
  onSignedUrlReady?: (signedUrl: string) => void;
}

/**
 * An image component that automatically signs URLs for remote session requests.
 *
 * Use this instead of <img> for any images loaded from the API in remote chat mode.
 * In non-remote mode, it behaves exactly like a regular <img> tag.
 */
export function SecureImage({
  src,
  fallback,
  onSignedUrlReady,
  alt = '',
  ...props
}: SecureImageProps) {
  const [signedSrc, setSignedSrc] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!src) {
      setSignedSrc(undefined);
      setIsLoading(false);
      return;
    }

    // Check if URL needs signing
    if (!urlNeedsSigning(src)) {
      setSignedSrc(src);
      setIsLoading(false);
      onSignedUrlReady?.(src);
      return;
    }

    setIsLoading(true);

    signUrl(src)
      .then(signed => {
        if (mountedRef.current) {
          setSignedSrc(signed);
          setIsLoading(false);
          onSignedUrlReady?.(signed);
        }
      })
      .catch(error => {
        console.warn('[SecureImage] Failed to sign URL:', error);
        if (mountedRef.current) {
          // Fall back to unsigned URL
          setSignedSrc(src);
          setIsLoading(false);
        }
      });
  }, [src, onSignedUrlReady]);

  if (isLoading) {
    return fallback ? <>{fallback}</> : null;
  }

  if (!signedSrc) {
    return null;
  }

  return <img src={signedSrc} alt={alt} {...props} />;
}

// ============================================================================
// SecureVideo
// ============================================================================

export interface SecureVideoProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src'> {
  /** The video source URL to sign and load */
  src: string | undefined;
  /** Optional fallback to show while signing/loading */
  fallback?: React.ReactNode;
  /** Optional callback when the signed URL is ready */
  onSignedUrlReady?: (signedUrl: string) => void;
}

/**
 * A video component that automatically signs URLs for remote session requests.
 *
 * Use this instead of <video> for any videos loaded from the API in remote chat mode.
 * In non-remote mode, it behaves exactly like a regular <video> tag.
 */
export function SecureVideo({
  src,
  fallback,
  onSignedUrlReady,
  ...props
}: SecureVideoProps) {
  const [signedSrc, setSignedSrc] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!src) {
      setSignedSrc(undefined);
      setIsLoading(false);
      return;
    }

    // Check if URL needs signing
    if (!urlNeedsSigning(src)) {
      setSignedSrc(src);
      setIsLoading(false);
      onSignedUrlReady?.(src);
      return;
    }

    setIsLoading(true);

    signUrl(src)
      .then(signed => {
        if (mountedRef.current) {
          setSignedSrc(signed);
          setIsLoading(false);
          onSignedUrlReady?.(signed);
        }
      })
      .catch(error => {
        console.warn('[SecureVideo] Failed to sign URL:', error);
        if (mountedRef.current) {
          // Fall back to unsigned URL
          setSignedSrc(src);
          setIsLoading(false);
        }
      });
  }, [src, onSignedUrlReady]);

  if (isLoading) {
    return fallback ? <>{fallback}</> : null;
  }

  if (!signedSrc) {
    return null;
  }

  return <video src={signedSrc} {...props} />;
}

// ============================================================================
// SecureSource (for use inside <video> with multiple sources)
// ============================================================================

export interface SecureSourceProps {
  /** The source URL to sign */
  src: string | undefined;
  /** MIME type of the source */
  type?: string;
}

/**
 * A source element that automatically signs URLs for remote session requests.
 * Use this inside <video> elements that need multiple source formats.
 */
export function SecureSource({ src, type }: SecureSourceProps) {
  const [signedSrc, setSignedSrc] = useState<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!src) {
      setSignedSrc(undefined);
      return;
    }

    if (!urlNeedsSigning(src)) {
      setSignedSrc(src);
      return;
    }

    signUrl(src)
      .then(signed => {
        if (mountedRef.current) {
          setSignedSrc(signed);
        }
      })
      .catch(() => {
        if (mountedRef.current) {
          setSignedSrc(src);
        }
      });
  }, [src]);

  if (!signedSrc) {
    return null;
  }

  return <source src={signedSrc} type={type} />;
}

// ============================================================================
// useSignedUrl hook (for custom use cases)
// ============================================================================

/**
 * Hook to get a signed URL for any resource.
 * Useful when you need the signed URL for custom rendering or other purposes.
 */
export function useSignedUrl(url: string | undefined): {
  signedUrl: string | undefined;
  isLoading: boolean;
} {
  const [signedUrl, setSignedUrl] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!url) {
      setSignedUrl(undefined);
      setIsLoading(false);
      return;
    }

    if (!urlNeedsSigning(url)) {
      setSignedUrl(url);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);

    signUrl(url)
      .then(signed => {
        if (mountedRef.current) {
          setSignedUrl(signed);
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (mountedRef.current) {
          setSignedUrl(url);
          setIsLoading(false);
        }
      });
  }, [url]);

  return { signedUrl, isLoading };
}
