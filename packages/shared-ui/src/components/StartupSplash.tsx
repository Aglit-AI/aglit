/** Shared, theme-aware startup surface for module loading and account restoration. */
export function StartupSplash() {
  return <div role="status" aria-label="Loading Aglit" style={{
    position: 'fixed', inset: 0, display: 'grid', placeItems: 'center',
    background: 'var(--aglit-color-canvas)', color: 'var(--aglit-color-text)',
  }}>
    <img src="/logo-icon.png" alt="" width={72} height={72} />
  </div>;
}
