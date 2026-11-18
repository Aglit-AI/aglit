import { useState } from 'react';
import { Apple, Check, ChevronDown, GitBranch, Laptop, LockKeyhole, Play, ShieldCheck, Smartphone, Workflow } from 'lucide-react';
import { APP_ORIGIN } from '../config';
import { HomeSandboxDownload } from '../components/HomeHeroActions';
import { HomeTeamPreview } from './HomeTeamPreviews';
import type { ComponentType, ReactNode } from 'react';
import './HomeTourOperations.css';

const stages = [
  { name: 'Build', type: 'Command', detail: 'pnpm build', result: 'Build artifact ready' },
  { name: 'Verify', type: 'Agent', detail: 'Review the checkout in the preview build.', result: 'Desktop and mobile checks passed' },
  { name: 'Deploy', type: 'Command', detail: 'pnpm deploy', result: 'Release published' },
] as const;

export function HomeTourPipelines({ title }: { title: string }) {
  const [selected, setSelected] = useState(0);
  const step = stages[selected];
  return (
    <section className="home-tour-chapter home-tour-chapter--wide" id="pipelines" aria-labelledby="home-pipelines-title">
      <details className="tour-pipeline">
        <summary>
          <Workflow size={22} aria-hidden="true" />
          <span><strong id="home-pipelines-title">{title}</strong><small>Build, verify, and deploy from the same workflow.</small></span>
          <ChevronDown className="tour-pipeline-chevron" size={20} aria-hidden="true" />
        </summary>
        <div className="tour-pipeline-body">
          <div className="tour-pipeline-path" role="group" aria-label="Example pipeline stages">
            {stages.map(({ name, type }, index) => (
              <button key={name} type="button" aria-pressed={selected === index} onClick={() => setSelected(index)}>
                <Check size={15} aria-hidden="true" /><span>{name}<small>{type}</small></span>
              </button>
            ))}
          </div>
          <div className="tour-pipeline-log" role="status">
            <span><GitBranch size={14} aria-hidden="true" /> main · Website release · Example run</span>
            <code>{step.detail}</code>
            <span><Check size={14} aria-hidden="true" /> {step.result}</span>
          </div>
          <a href={`${APP_ORIGIN}/?settings=pipelines`}>Open Pipelines ↗</a>
        </div>
      </details>
    </section>
  );
}

export function HomeTourTeamMembers() {
  return (
    <div id="teams" className="home-tour-team-members">
      <HomeTeamPreview kind="team-management" />
      <a className="tour-section-link" href={`${APP_ORIGIN}/?settings=teams`}>Manage your team ↗</a>
    </div>
  );
}

const platforms = [
  { id: 'mac', label: 'macOS', device: 'MacBook Pro', icon: Apple, scope: 'Sandbox workspace' },
  { id: 'windows', label: 'Windows', device: 'Windows laptop', icon: Laptop, scope: 'Sandbox workspace' },
  { id: 'ios', label: 'iOS', device: 'iPhone 17', icon: Smartphone, scope: 'Assigned iPhone session' },
] as const;

export function HomeTourSandbox({ title, PhoneFrame }: { title: string; PhoneFrame: ComponentType<{ label: string; children: ReactNode }> }) {
  const [selected, setSelected] = useState<(typeof platforms)[number]['id']>('mac');
  const [ran, setRan] = useState(false);
  const platform = platforms.find(item => item.id === selected) ?? platforms[0];
  const screen = (
    <div className="tour-sandbox-screen" data-platform={selected}>
      <div className="tour-sandbox-menubar"><span>{selected === 'ios' ? 'Aglit' : platform.device}</span><span>{selected === 'ios' ? 'Live session' : '9:41'}</span></div>
      <div className="tour-sandbox-window">
        <strong><ShieldCheck size={17} aria-hidden="true" /> {platform.scope}</strong>
        {selected === 'ios' ? (
          <span><LockKeyhole size={13} aria-hidden="true" /> Paired device access</span>
        ) : (
          <ul className="tour-sandbox-access" aria-label="Example workspace permissions">
            <li><Check size={14} aria-hidden="true" /><span>Checkout project</span><small>Allowed</small></li>
            <li><LockKeyhole size={14} aria-hidden="true" /><span>Personal folders</span><small>Outside scope</small></li>
          </ul>
        )}
        <p>{ran ? (selected === 'ios' ? 'Mobile checkout verified on the assigned iPhone.' : 'Checkout checks passed on this device.') : 'Verify checkout on this device.'}</p>
        <button type="button" onClick={() => setRan(!ran)}><Play size={13} aria-hidden="true" /> {ran ? 'Reset demo' : 'Run demo check'}</button>
      </div>
    </div>
  );
  return (
    <section className="home-tour-chapter" id="download-sandbox" aria-labelledby="tour-sandbox-title">
      <div className="home-tour-copy">
        <h3 id="tour-sandbox-title">{title}</h3>
        <p>See a task run in a sandbox workspace on Mac or Windows, or try the assigned iPhone view for mobile checks.</p>
        <HomeSandboxDownload />
      </div>
      <div className="home-tour-stage tour-sandbox">
        <div className="tour-sandbox-platforms" role="group" aria-label="Sandbox demo platform">
          {platforms.map(({ id, label, icon: Icon }) => (
            <button type="button" key={id} aria-pressed={selected === id} onClick={() => { setSelected(id); setRan(false); }}>
              <Icon size={16} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        {selected === 'ios' ? <PhoneFrame label="Sandboxed Computers iPhone preview">{screen}</PhoneFrame> : (
          <div className="tour-sandbox-laptop" role="group" aria-label={platform.device + ' preview'}>
            <div className="tour-sandbox-bezel">{screen}</div>
            <div className="tour-sandbox-base" aria-hidden="true" />
          </div>
        )}
      </div>
    </section>
  );
}
