import styles from './NativeAppLinkHandoff.module.css';

type Props = { href: string; onContinueInBrowser(): void };

/** Explicit, optional handoff; the website remains usable without an installed app. */
export function NativeAppLinkHandoff({ href, onContinueInBrowser }: Props) {
  return (
    <main className={styles.root}>
      <section className={styles.card}>
        <img src="/favicon.png" alt="Aglit" className={styles.logo} />
        <h1 className={styles.heading}>Open in Aglit</h1>
        <p className={styles.description}>Continue in the app, or use Aglit in this browser.</p>
        <a href={href} className={styles.open}>Open in Aglit</a>
        <button type="button" onClick={onContinueInBrowser} className={styles.continue}>
          Continue in browser
        </button>
      </section>
    </main>
  );
}
