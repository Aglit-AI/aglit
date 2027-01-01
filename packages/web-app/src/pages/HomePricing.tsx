import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Minus, Plus } from 'lucide-react';

import { DEVICE_CONTACT } from '../content/homePricing';
import { useTypedTranslation } from '../i18n';
import { useHomeArrival } from './HomeArrival';
import './HomeLowerSections.css';

const MAX_DEVICES = 50;

export function HomePricing() {
  const { t } = useTypedTranslation();
  const section = useRef<HTMLElement>(null);
  const [devices, setDevices] = useState(4);
  const [roll, setRoll] = useState(0);
  useHomeArrival(section);

  // The demos above load late and push this section down, so a link to #pricing
  // keeps its place until they settle or the visitor scrolls.
  useEffect(() => {
    if (window.location.hash !== '#pricing') return;
    const observer = new ResizeObserver(() => section.current?.scrollIntoView({ behavior: 'instant' }));
    observer.observe(document.body);
    const main = section.current?.parentElement;
    if (main) observer.observe(main);
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const release = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      inputs.forEach(input => window.removeEventListener(input, release));
    };
    const timer = window.setTimeout(release, 5000);
    inputs.forEach(input => window.addEventListener(input, release, { passive: true }));
    return release;
  }, []);
  const [selfHosted, setSelfHosted] = useState(false);
  const paidDevices = selfHosted ? 0 : devices - 1;
  const changeDevices = (step: 1 | -1) => {
    setRoll(step);
    setDevices(value => Math.min(MAX_DEVICES, Math.max(1, value + step)));
  };
  const bill = [
    { label: t('webApp.homePricing.first'), value: t('webApp.homePricing.free') },
    { label: t('webApp.homePricing.additional'), value: t(selfHosted ? 'webApp.homePricing.free' : 'webApp.homePricing.perDevice'), paid: paidDevices > 0 },
    { label: t('webApp.homePricing.people'), value: t('webApp.homePricing.included') },
    { label: t('webApp.homePricing.ai'), value: t('webApp.homePricing.aiValue') },
  ];
  return (
    <section ref={section} id="pricing" className="home-lower home-pricing" aria-labelledby="home-pricing-title"
      style={{ '--roll': roll } as CSSProperties}>
      <header className="home-lower-heading">
        <h2 id="home-pricing-title" data-arrives>{t('webApp.homePricing.title')}</h2>
        <p>{t('webApp.homePricing.intro')}</p>
      </header>

      <div className="home-pricing-controls">
        <div className="home-pricing-people" role="group" aria-label={t('webApp.homePricing.devices')}>
          <span>{t('webApp.homePricing.devices')}</span>
          <button type="button" aria-label={t('webApp.homePricing.fewer')} disabled={devices === 1}
            onClick={() => changeDevices(-1)}><Minus size={18} aria-hidden="true" /></button>
          <output><b key={devices} className="home-pricing-roll">{devices}</b></output>
          <button type="button" aria-label={t('webApp.homePricing.more')} disabled={devices === MAX_DEVICES}
            onClick={() => changeDevices(1)}><Plus size={18} aria-hidden="true" /></button>
        </div>
        <div className="home-pricing-where" role="radiogroup" aria-label={t('webApp.homePricing.where')}>
          {[false, true].map(value => (
            <label key={String(value)}>
              <input type="radio" name="home-pricing-where" checked={selfHosted === value} onChange={() => setSelfHosted(value)} />
              <span>{t(value ? 'webApp.homePricing.selfHosted' : 'webApp.homePricing.hosted')}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="home-pricing-bill">
        <div className="home-pricing-total" role="status">
          <strong key={paidDevices} className="home-pricing-roll">
            {paidDevices === 0 ? t('webApp.homePricing.free') : paidDevices === 1
              ? t('webApp.homePricing.onePaid')
              : t('webApp.homePricing.paid', { count: paidDevices })}
          </strong>
          <p>{t(selfHosted ? 'webApp.homePricing.selfBody' : 'webApp.homePricing.hostedBody')}</p>
          {selfHosted ? <a href="/docs/#self-host-on-your-tailnet">{t('webApp.homePricing.guide')}</a>
            : <a href={DEVICE_CONTACT}>{t('webApp.homePricing.askPrice')}</a>}
        </div>
        <div>
          <h3>{t('webApp.homePricing.ledgerTitle')}</h3>
          <dl data-arrives>
            {bill.map(row => (
              <div key={row.label} data-paid={row.paid || undefined}><dt>{row.label}</dt><dd>{row.value}</dd></div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
