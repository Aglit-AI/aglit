import { useRef, type ReactNode } from 'react';
import { Plus } from 'lucide-react';

import { SEAT_CONTACT } from '../content/homePricing';
import { showOpenSource } from '../content/openSource';
import { useTypedTranslation } from '../i18n';
import { useHomeArrival } from './HomeArrival';
import './HomeLowerSections.css';

type Answer = { id: string; question: string; body: ReactNode };

export function HomeFaq() {
  const { t } = useTypedTranslation();
  const section = useRef<HTMLElement>(null);
  useHomeArrival(section);
  const answers: Answer[] = [
    { id: 'control', question: t('webApp.homeFaq.controlQ'), body: <>
      <p>{t('webApp.homeFaq.controlA')}</p><p>{t('webApp.homeFaq.controlA2')}</p>
      <a href="/docs/#team-roles-and-permissions">{t('webApp.homeFaq.controlLink')}</a></> },
    { id: 'stop', question: t('webApp.homeFaq.stopQ'), body: <p>{t('webApp.homeFaq.stopA')}</p> },
    { id: 'encrypted', question: t('webApp.homeFaq.encryptedQ'), body: <>
      <p>{t('webApp.homeFaq.encryptedA')}</p><p>{t('webApp.homeFaq.encryptedA2')}</p>
      <a href="/blog/private-tunnels-2fa-end-to-end-encryption">{t('webApp.homeFaq.encryptedLink')}</a></> },
    { id: 'where', question: t('webApp.homeFaq.whereQ'), body: <p>{t('webApp.homeFaq.whereA')}</p> },
    { id: 'ai', question: t('webApp.homeFaq.aiQ'), body: <>
      <p>{t('webApp.homeFaq.aiA')}</p><a href="/docs/#models">{t('webApp.homeFaq.aiLink')}</a></> },
    // The license answer describes source people can read, so it waits for the repository like the section above.
    ...(showOpenSource ? [{ id: 'license', question: t('webApp.homeFaq.licenseQ'), body: <>
      <p>{t('webApp.homeFaq.licenseA')}</p><p>{t('webApp.homeFaq.licenseA2')}</p></> }] : []),
    { id: 'self-host', question: t('webApp.homeFaq.selfHostQ'), body: <>
      <p>{t('webApp.homeFaq.selfHostA')}</p><a href="/docs/#self-host-on-your-tailnet">{t('webApp.homeFaq.selfHostLink')}</a>
      <a href={SEAT_CONTACT}>{t('webApp.homeFaq.selfHostKey')}</a></> },
    { id: 'platforms', question: t('webApp.homeFaq.platformsQ'), body: <p>{t('webApp.homeFaq.platformsA')}</p> },
    { id: 'remove', question: t('webApp.homeFaq.removeQ'), body: <>
      <p>{t('webApp.homeFaq.removeA')}</p><code>aglit uninstall</code><p>{t('webApp.homeFaq.removeA2')}</p></> },
  ];
  return (
    <section ref={section} id="faq" className="home-lower home-faq" aria-labelledby="home-faq-title">
      <header className="home-lower-heading">
        <h2 id="home-faq-title" data-arrives>{t('webApp.homeFaq.title')}</h2>
        <p>{t('webApp.homeFaq.intro')}</p>
        <a href="/docs/">{t('webApp.homeFaq.docs')}</a>
      </header>
      <div className="home-faq-list">
        {answers.map((answer, index) => (
          <details key={answer.id} id={`faq-${answer.id}`} open={index === 0}>
            <summary><h3>{answer.question}</h3><Plus size={18} aria-hidden="true" /></summary>
            <div className="home-faq-answer">{answer.body}</div>
          </details>
        ))}
      </div>
    </section>
  );
}
