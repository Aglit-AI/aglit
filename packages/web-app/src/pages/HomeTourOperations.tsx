import { useState } from 'react';
import { Check, GitBranch, Laptop, LockKeyhole, Package, Play, Rocket, Server, ShieldCheck, Smartphone, Workflow } from 'lucide-react';
import { DesktopPlatformIcon } from '@aglit-ai/runtime-ui/homepage-demo';
import { HomeTeamPreview } from './HomeTeamPreviews';
import type { ComponentType, ReactNode } from 'react';
import './HomeTourOperations.css';

const releaseSteps = [
  { name: 'Source', icon: GitBranch, detail: 'main', result: 'Revision selected', log: 'Use the revision from the registered branch for the entire release.' },
  { name: 'Build', icon: Package, detail: 'pnpm build', result: 'Build ready', log: 'Build the site once and pass the artifact to the deployment stages.' },
  { name: 'Staging', icon: Server, detail: 'Deploy the build to staging', result: 'Staging deployed', log: 'Give the test workflow the live staging URL.' },
  { name: 'E2E workflow', icon: Workflow, detail: 'Open staging on desktop and mobile. Complete checkout and attach proof.', result: 'Checkout passed on both devices', log: 'A Virtual Employee runs the flow in a real browser after staging deploys.' },
  { name: 'Production', icon: Rocket, detail: 'Promote the verified build', result: 'Production deployed', log: 'Run the production stage after the staging workflow passes and any approval is granted.' },
] as const;

export function HomeTourPipelines({ title, children }: { title: string; children?: ReactNode }) {
  const [selected, setSelected] = useState<number | null>(null);
  const step = selected === null ? null : releaseSteps[selected];
  function renderStep(index: number) {
    const { name, icon: Icon } = releaseSteps[index];
    return (
      <button type="button" aria-pressed={selected === index} onClick={() => setSelected(current => current === index ? null : index)}>
        <span className="tour-deployment-icon"><Icon size={17} aria-hidden="true" /></span>
        <span>{name}</span>
      </button>
    );
  }
  return (
    <section className="home-tour-chapter home-tour-chapter--deployment" id="pipelines" aria-labelledby="home-pipelines-title">
      <div className="home-tour-copy">
        <h3 id="home-pipelines-title">{title}</h3>
        <p>Deploy to staging, then run an agentic workflow against the live build. Virtual Employees can test end to end on real devices and attach proof before you release to production.</p>
        <a className="tour-section-link" href="/docs#pipelines">Read the Pipelines docs</a>
      </div>
      <div className="home-tour-stage tour-deployment">
        <ol className="tour-deployment-flow" aria-label="Example release pipeline">
          {[0, 1, 2, 4].map(index => (
            <li key={releaseSteps[index].name}>
              {renderStep(index)}
              {index === 2 && <div className="tour-deployment-workflows" role="group" aria-label="Staging workflows">
                {renderStep(3)}
              </div>}
            </li>
          ))}
        </ol>
        {step && <div className="tour-deployment-output" role="status">
          <strong>{step.name}</strong>
          <code>{step.detail}</code>
          <p>{step.log}</p>
          <span><Check size={15} aria-hidden="true" />{step.result}</span>
        </div>}
      </div>
      {children}
    </section>
  );
}

export function HomeTourTeamMembers() {
  return (
    <div id="teams" className="home-tour-team-members">
      <HomeTeamPreview kind="team-management" compact />
    </div>
  );
}

function ApplePlatformIcon({ size, ...props }: { size: number; 'aria-hidden'?: boolean }) {
  return <DesktopPlatformIcon platform="apple" width={size} height={size} {...props} />;
}

const platforms = [
  { id: 'mac', label: 'macOS', device: 'MacBook Pro', icon: ApplePlatformIcon, scope: 'Sandbox workspace' },
  { id: 'windows', label: 'Windows', device: 'Windows laptop', icon: Laptop, scope: 'Sandbox workspace' },
  { id: 'ios', label: 'iOS', device: 'iPhone 17', icon: Smartphone, scope: 'Assigned iPhone session' },
] as const;

export function HomeTourSandbox({ PhoneFrame }: { PhoneFrame: ComponentType<{ label: string; children: ReactNode }> }) {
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
      <div className="home-tour-stage tour-sandbox">
        <div className="tour-sandbox-platforms" role="group" aria-label="Sandbox demo platform">
          {platforms.map(({ id, label, icon: Icon }) => (
            <button type="button" key={id} aria-pressed={selected === id} onClick={() => { setSelected(id); setRan(false); }}>
              <Icon size={16} aria-hidden /> {label}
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
  );
}
