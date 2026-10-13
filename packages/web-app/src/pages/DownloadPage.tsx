import { Navigate } from 'react-router-dom';

/** Preserve old bookmarks while the home-page Download CTA selects the installer. */
export function DownloadPage() {
  return <Navigate replace to="/" />;
}
