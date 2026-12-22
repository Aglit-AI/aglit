import { useEffect, useRef, useState } from 'react';
import { AGLIT_SOURCE_REPO_URL } from '@aglit-ai/types';

import { showOpenSource } from '../content/openSource';
import { useTypedTranslation } from '../i18n';
import type { DemoSession, SealedMessage } from './homeWireCrypto';
import './HomeLowerSections.css';

const TAMPERED_AT = 9;
const SOURCE_URL = `${AGLIT_SOURCE_REPO_URL}/blob/master/packages/crypto/src/remote-session-crypto.ts`;

function changeOneCharacter(message: SealedMessage): SealedMessage {
  const { ciphertext } = message;
  const replacement = ciphertext[TAMPERED_AT] === 'x' ? 'k' : 'x';
  return { ...message, ciphertext: ciphertext.slice(0, TAMPERED_AT) + replacement + ciphertext.slice(TAMPERED_AT + 1) };
}

/** A real sealed message: the visitor's text goes through the product's own encryption functions, in this tab. */
export function HomeWire() {
  const { t } = useTypedTranslation();
  const sample = t('webApp.homeWire.sample');
  const section = useRef<HTMLElement>(null);
  const touched = useRef(false);
  const [session, setSession] = useState<DemoSession | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState(sample);
  const [sent, setSent] = useState<SealedMessage | null>(null);
  const [tampered, setTampered] = useState(false);

  // Load the encryption code only when the section is close to the viewport.
  useEffect(() => {
    const element = section.current;
    if (!element) return;
    let live = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void import('./homeWireCrypto').then(module => module.openDemoSession())
        .then(next => { if (live) setSession(next); })
        .catch(() => { if (live) setFailed(true); });
    }, { rootMargin: '500px 0px' });
    observer.observe(element);
    return () => { live = false; observer.disconnect(); };
  }, []);

  // Type the sample once, when the visitor arrives. It stops as soon as they take over.
  useEffect(() => {
    const element = section.current;
    if (!session || !element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let timer = 0;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      if (touched.current) return;
      let length = 0;
      const type = () => {
        if (touched.current) return;
        length += 1;
        setText(sample.slice(0, length));
        if (length < sample.length) timer = window.setTimeout(type, 62);
      };
      type();
    }, { threshold: .55 });
    observer.observe(element);
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [session, sample]);

  useEffect(() => {
    if (!session) return;
    setSent(session.seal(text));
    setTampered(false);
  }, [session, text]);

  const carried = sent && tampered ? changeOneCharacter(sent) : sent;
  const opened = session && carried ? session.open(carried) : null;
  const refused = Boolean(carried) && opened === null;
  const bytes = carried ? Math.floor(carried.ciphertext.replace(/=+$/, '').length * 3 / 4) : 0;

  return (
    <section ref={section} id="relay" className="home-lower home-wire" aria-labelledby="home-wire-title">
      <header className="home-lower-heading">
        <h2 id="home-wire-title">{t('webApp.homeWire.title')}</h2>
        <p>{t('webApp.homeWire.intro')}</p>
      </header>
      <div className="home-wire-path" data-refused={refused || undefined}>
        <div className="home-wire-end">
          <h3>{t('webApp.homeWire.browser')}</h3>
          <label className="sr-only" htmlFor="home-wire-input">{t('webApp.homeWire.inputLabel')}</label>
          <textarea
            id="home-wire-input"
            value={text}
            maxLength={60}
            rows={3}
            spellCheck={false}
            autoComplete="off"
            onFocus={() => { touched.current = true; }}
            onChange={event => { touched.current = true; setText(event.target.value.replace(/\n/g, ' ')); }}
          />
        </div>
        <div className="home-wire-relay">
          <h3>{t('webApp.homeWire.relay')}</h3>
          {failed ? <p>{t('webApp.homeWire.unavailable')}</p> : carried ? (
            <p className="home-wire-cipher" role="img" aria-label={t('webApp.homeWire.sealed')}>
              {carried.ciphertext.slice(0, TAMPERED_AT)}
              <mark data-changed={tampered || undefined}>{carried.ciphertext[TAMPERED_AT]}</mark>
              {carried.ciphertext.slice(TAMPERED_AT + 1)}
            </p>
          ) : <p className="home-wire-cipher">{t('webApp.homeWire.sealing')}</p>}
          {failed ? null : (
            <div className="home-wire-relay-foot">
              <p>{carried ? t('webApp.homeWire.relayMeta', { bytes }) : null}</p>
              <button type="button" disabled={!carried}
                onClick={() => { touched.current = true; setTampered(value => !value); }}>
                {t(tampered ? 'webApp.homeWire.restore' : 'webApp.homeWire.tamper')}
              </button>
            </div>
          )}
        </div>
        <div className="home-wire-end home-wire-end--computer">
          <h3>{t('webApp.homeWire.computer')}</h3>
          <p className="home-wire-opened">{refused ? t('webApp.homeWire.refused') : opened}</p>
          <p className="home-wire-result" role="status">
            {carried ? t(refused ? 'webApp.homeWire.refusedBody' : 'webApp.homeWire.opened') : null}
          </p>
        </div>
      </div>
      <footer className="home-wire-foot">
        <p>{t('webApp.homeWire.note')}</p>
        {showOpenSource ? <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{t('webApp.homeWire.source')}</a> : null}
        <a href="/blog/private-tunnels-2fa-end-to-end-encryption">{t('webApp.homeWire.details')}</a>
      </footer>
    </section>
  );
}
