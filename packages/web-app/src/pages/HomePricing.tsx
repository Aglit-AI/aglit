import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Minus, Plus } from 'lucide-react';

import { SEAT_CONTACT, SEAT_PRICE_USD } from '../content/homePricing';
import { useTypedTranslation } from '../i18n';
import { useHomeArrival } from './HomeArrival';
import './HomeLowerSections.css';

const MAX_PEOPLE = 50;
const MAX_LINES = 6;
const LINE_GAP = 25;
const FIRST_LINE = 66;
const JOIN_AT = 300;
const SEATS_AT = 650;

const dollars = (amount: number) => `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
const lineY = (index: number) => FIRST_LINE + index * LINE_GAP;

/** One line per person: free alone, joined for a 30-day trial, then a paid seat each. */
function PeopleLines({ people }: { people: number }) {
  const lines = Array.from({ length: Math.min(people, MAX_LINES) }, (_, index) => lineY(index));
  const team = people > 1;
  return (
    <>
      <svg className="home-pricing-lines" viewBox="0 0 1000 214" preserveAspectRatio="none" aria-hidden="true">
        <path className="home-pricing-agent" d="M0 26H1000" />
        {lines.map((y, index) => {
          const start = index === 0
            ? `M0 ${y}H${SEATS_AT}`
            : `M${JOIN_AT} ${FIRST_LINE}C${JOIN_AT + 55} ${FIRST_LINE} ${JOIN_AT + 35} ${y} ${JOIN_AT + 100} ${y}H${SEATS_AT}`;
          return (
            <g key={y}>
              <path className="home-pricing-person home-pricing-join" d={start} />
              {team ? <path className="home-pricing-after home-pricing-glow" d={`M${SEATS_AT} ${y}H1000`} /> : null}
              <path className={`home-pricing-after ${team ? 'home-pricing-seat' : 'home-pricing-person'}`} d={`M${SEATS_AT} ${y}H1000`} />
            </g>
          );
        })}
      </svg>
      {/* The plot is 214px tall, like the drawing, so these sit exactly on the line ends and stay round. */}
      {lines.map(y => <i key={y} className="home-pricing-end" style={{ top: y }} aria-hidden="true" />)}
    </>
  );
}

export function HomePricing() {
  const { t } = useTypedTranslation();
  const section = useRef<HTMLElement>(null);
  const [people, setPeople] = useState(4);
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
  const team = people > 1;
  const price = SEAT_PRICE_USD;
  const changePeople = (step: 1 | -1) => {
    setRoll(step);
    setPeople(value => Math.min(MAX_PEOPLE, Math.max(1, value + step)));
  };
  const stages = [
    { key: 'start', title: t('webApp.homePricing.stageStart'), body: t('webApp.homePricing.stageStartBody') },
    team
      ? { key: 'join', title: t('webApp.homePricing.stageJoin'), body: t('webApp.homePricing.stageJoinBody') }
      : { key: 'join', title: t('webApp.homePricing.stageJoinAlone'), body: t('webApp.homePricing.stageJoinAloneBody') },
    team
      ? { key: 'seats', title: t('webApp.homePricing.stageSeats'), body: t('webApp.homePricing.stageSeatsBody') }
      : { key: 'seats', title: t('webApp.homePricing.stageSeatsAlone'), body: t('webApp.homePricing.stageSeatsAloneBody') },
  ];
  const bill = [
    { label: t('webApp.homePricing.solo'), value: t('webApp.homePricing.free') },
    { label: t('webApp.homePricing.selfHostRow'), value: t('webApp.homePricing.free') },
    { label: t('webApp.homePricing.agentsRow'), value: t('webApp.homePricing.noSeat') },
    { label: t('webApp.homePricing.ai'), value: t('webApp.homePricing.aiValue') },
    { label: t('webApp.homePricing.seat'), value: t('webApp.homePricing.seatValue'), paid: true },
  ];
  return (
    <section ref={section} id="pricing" className="home-lower home-pricing" aria-labelledby="home-pricing-title"
      style={{ '--roll': roll } as CSSProperties}>
      <header className="home-lower-heading">
        <h2 id="home-pricing-title" data-arrives>{t('webApp.homePricing.title')}</h2>
        <p>{t('webApp.homePricing.intro')}</p>
      </header>

      <div className="home-pricing-controls">
        <div className="home-pricing-people" role="group" aria-label={t('webApp.homePricing.people')}>
          <span>{t('webApp.homePricing.people')}</span>
          <button type="button" aria-label={t('webApp.homePricing.fewer')} disabled={people === 1}
            onClick={() => changePeople(-1)}><Minus size={18} aria-hidden="true" /></button>
          <output><b key={people} className="home-pricing-roll">{people}</b></output>
          <button type="button" aria-label={t('webApp.homePricing.more')} disabled={people === MAX_PEOPLE}
            onClick={() => changePeople(1)}><Plus size={18} aria-hidden="true" /></button>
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

      <div className="home-pricing-chart" data-arrives data-team={team || undefined}>
        <ol className="home-pricing-stages">
          {stages.map(stage => (
            <li key={stage.key}><strong>{stage.title}</strong><span>{stage.body}</span></li>
          ))}
        </ol>
        <div className="home-pricing-plot">
          <PeopleLines people={people} />
          <span className="home-pricing-agent-label">{t('webApp.homePricing.agents')}</span>
          {people > MAX_LINES
            ? <span className="home-pricing-more">{t('webApp.homePricing.moreLines', { count: people - MAX_LINES })}</span>
            : null}
        </div>
      </div>

      <div className="home-pricing-bill">
        <div className="home-pricing-total" role="status">
          {!team ? (
            <><strong key={people} className="home-pricing-roll">{t('webApp.homePricing.totalAlone')}</strong><p>{t('webApp.homePricing.totalAloneBody')}</p></>
          ) : price !== null ? (
            <><strong key={people} className="home-pricing-roll">{t('webApp.homePricing.totalTeamPrice', { total: dollars(price * people) })}</strong>
              <p>{t('webApp.homePricing.totalTeamBody', { price: dollars(price) })}</p></>
          ) : (
            <><strong key={people} className="home-pricing-roll">{t('webApp.homePricing.totalTeam', { count: people })}</strong>
              <p>{t(selfHosted ? 'webApp.homePricing.totalTeamSelfHosted' : 'webApp.homePricing.totalTeamHosted')}</p></>
          )}
          {team && price === null ? <a href={SEAT_CONTACT}>{t('webApp.homePricing.askPrice')}</a> : null}
        </div>
        <div>
          <h3>{t('webApp.homePricing.ledgerTitle')}</h3>
          <dl data-arrives>
            {bill.map(row => (
              <div key={row.label} data-paid={row.paid || undefined}><dt>{row.label}</dt><dd>{row.value}</dd></div>
            ))}
          </dl>
          <p className="home-pricing-lapse">{t('webApp.homePricing.lapse')}</p>
        </div>
      </div>
    </section>
  );
}
