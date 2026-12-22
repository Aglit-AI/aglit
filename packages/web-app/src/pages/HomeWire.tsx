import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AGLIT_SOURCE_REPO_URL } from '@aglit-ai/types';

import { showOpenSource } from '../content/openSource';
import { useTypedTranslation } from '../i18n';
import { useHomeArrival } from './HomeArrival';
import type { DemoSession, SealedMessage } from './homeWireCrypto';
import './HomeLowerSections.css';

const TAMPERED_AT = 9;
const SOURCE_URL = `${AGLIT_SOURCE_REPO_URL}/blob/master/packages/crypto/src/remote-session-crypto.ts`;
/** When a capsule reaches the computer. The whole trip is 950ms in HomeLowerSections.css. */
const ARRIVES_MS = 700;

type Cargo = { message: SealedMessage; broken: boolean };
type Packet = { id: number; label: string; broken: boolean };

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function changeOneCharacter(message: SealedMessage): SealedMessage {
  const { ciphertext } = message;
  const replacement = ciphertext[TAMPERED_AT] === 'x' ? 'k' : 'x';
  return { ...message, ciphertext: ciphertext.slice(0, TAMPERED_AT) + replacement + ciphertext.slice(TAMPERED_AT + 1) };
}

function sealedBytes(ciphertext: string): number[] {
  try {
    return Array.from(atob(ciphertext.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0));
  } catch {
    return [];
  }
}

/** The sealed message as the relay holds it: one bar per byte. Bytes that differ from what was sent are marked. */
function ByteTrace({ sealed, carried }: { sealed: string; carried: string }) {
  const original = useMemo(() => sealedBytes(sealed), [sealed]);
  const bytes = useMemo(() => sealedBytes(carried), [carried]);
  return (
    <div className="home-wire-trace" aria-hidden="true">
      {bytes.map((byte, index) => (
        <i
          key={index}
          data-changed={original[index] !== byte || undefined}
          style={{ '--byte': Math.max(.05, byte / 255).toFixed(3) } as CSSProperties}
        />
      ))}
    </div>
  );
}

/** A real sealed message: the visitor's text goes through the product's own encryption functions, in this tab. */
export function HomeWire() {
  const { t } = useTypedTranslation();
  const sample = t('webApp.homeWire.sample');
  const section = useRef<HTMLElement>(null);
  const path = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const latest = useRef<Cargo | null>(null);
  const flight = useRef(0);
  const nextPacket = useRef(0);
  const [session, setSession] = useState<DemoSession | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState(sample);
  const [sent, setSent] = useState<SealedMessage | null>(null);
  const [tampered, setTampered] = useState(false);
  const [arrived, setArrived] = useState<SealedMessage | null>(null);
  const [packet, setPacket] = useState<Packet | null>(null);
  useHomeArrival(section);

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

  // Type the sample once, when the visitor reaches the diagram. It stops as soon as they take over.
  useEffect(() => {
    const element = path.current;
    if (!session || !element || prefersReducedMotion()) return;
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
    }, { threshold: .25 });
    observer.observe(element);
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [session, sample]);

  useEffect(() => {
    if (!session) return;
    setSent(session.seal(text));
    setTampered(false);
  }, [session, text]);

  const carried = useMemo(() => (sent && tampered ? changeOneCharacter(sent) : sent), [sent, tampered]);

  // One capsule is on the wire at a time. A newer message waits and leaves when this one lands,
  // and the computer opens a message only when its capsule arrives.
  const send = useCallback(function send() {
    const cargo = latest.current;
    if (!cargo) return;
    if (prefersReducedMotion()) {
      setArrived(cargo.message);
      return;
    }
    nextPacket.current += 1;
    setPacket({ id: nextPacket.current, label: cargo.message.ciphertext.slice(0, 4), broken: cargo.broken });
    flight.current = window.setTimeout(() => {
      flight.current = 0;
      setArrived(cargo.message);
      if (latest.current !== cargo) send();
    }, ARRIVES_MS);
  }, []);

  useEffect(() => {
    if (!carried) return;
    latest.current = { message: carried, broken: tampered };
    if (!flight.current) send();
  }, [carried, tampered, send]);

  useEffect(() => () => {
    window.clearTimeout(flight.current);
    flight.current = 0;
  }, []);

  const opened = useMemo(() => (session && arrived ? session.open(arrived) : null), [session, arrived]);
  const refused = Boolean(arrived) && opened === null;
  const bytes = carried ? Math.floor(carried.ciphertext.replace(/=+$/, '').length * 3 / 4) : 0;

  return (
    <section ref={section} id="relay" className="home-lower home-wire" aria-labelledby="home-wire-title">
      <header className="home-lower-heading">
        <h2 id="home-wire-title" data-arrives>{t('webApp.homeWire.title')}</h2>
        <p>{t('webApp.homeWire.intro')}</p>
      </header>
      <div ref={path} className="home-wire-path" data-arrives data-refused={refused || undefined}>
        <div className="home-wire-track" aria-hidden="true">
          <span className="home-wire-leg" />
          <span className="home-wire-leg home-wire-leg--out" />
          {packet ? (
            <span key={packet.id} className="home-wire-packet" data-broken={packet.broken || undefined}
              onAnimationEnd={() => setPacket(current => (current?.id === packet.id ? null : current))}>
              {packet.label}
            </span>
          ) : null}
        </div>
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
          {packet ? <span key={packet.id} className="home-wire-scan" data-broken={packet.broken || undefined} aria-hidden="true" /> : null}
          <h3>{t('webApp.homeWire.relay')}</h3>
          {failed ? <p>{t('webApp.homeWire.unavailable')}</p> : carried ? (
            <p className="home-wire-cipher" role="img" aria-label={t('webApp.homeWire.sealed')}>
              {carried.ciphertext.slice(0, TAMPERED_AT)}
              <mark data-changed={tampered || undefined}>{carried.ciphertext[TAMPERED_AT]}</mark>
              {carried.ciphertext.slice(TAMPERED_AT + 1)}
            </p>
          ) : <p className="home-wire-cipher">{t('webApp.homeWire.sealing')}</p>}
          {failed ? null : <ByteTrace sealed={sent?.ciphertext ?? ''} carried={carried?.ciphertext ?? ''} />}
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
            {arrived ? t(refused ? 'webApp.homeWire.refusedBody' : 'webApp.homeWire.opened') : null}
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
