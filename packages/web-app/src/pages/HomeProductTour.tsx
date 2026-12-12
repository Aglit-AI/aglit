import { HomeNextSection } from '../components/HomeHeroActions';
import { HomePhoneComputerDemo } from './HomePhoneComputerDemo';
import { HomeTourContextSelectors, PhoneDemoFrame } from './HomeTourDeviceControls';
import { useEffect, useState } from 'react';
import { ChevronLeft, LockKeyhole } from 'lucide-react';
import aglitIosIcon from '../../../mobile-app/assets/icon-ios.png';
import { ApprovalRequestFallback } from '@aglit-ai/runtime-ui/homepage-demo';
import { HomeDevTaskDemo } from './HomeDevTaskDemo';
import { HomeRelayDemo, HomeWorkspaceDemo } from './HomeWorkspaceDemo';
import { HomeTourPipelines, HomeTourSandbox, HomeTourTeamMembers } from './HomeTourOperations';
import { HomeSwarmDemo } from './HomeSwarmDemo';
import checkoutProof from './homepage-checkout-proof.jpg';
import { desktopAgent, HomeSharedDesktop, HomeStreamComposer } from './HomeSharedDesktop';
import { tourEmployees, tourNotifications, tourTask } from './homepageTourFixtures';
import './HomeProductTour.css';

const tourChapters = {
  workspace: { id: 'tour-workspace', label: 'Process Supervision' },
  tasks: { id: 'tour-tasks', label: 'Task Management' },
  team: { id: 'tour-desktop', label: 'Team Collaboration' },
  phone: { id: 'tour-phone', label: 'Anywhere Access' },
  swarm: { id: 'tour-swarm', label: 'Dev Swarm' },
  pipelines: { id: 'pipelines', label: 'Continuous Deployment' },
};
const chapters = Object.values(tourChapters);

function ProofPreview() {
  return (
    <div className="home-tour-proof">
      <span>Release QA · Sample proof</span>
      <strong>Checkout passed</strong>
      <ul>{tourTask.steps.map(step => <li key={step}>{step}</li>)}</ul>
    </div>
  );
}

function ControlDemo() {
  const [employee, setEmployee] = useState(tourEmployees[0]);
  const [deviceId, setDeviceId] = useState(employee.devices[0].deviceId);
  const [owner, setOwner] = useState<'employee' | 'you'>('employee');
  const [showProof, setShowProof] = useState(false);
  const device = employee.devices.find(option => option.deviceId === deviceId) ?? employee.devices[0];

  function resetControl() {
    setOwner('employee');
    setShowProof(false);
  }

  const showDesktop = device.kind !== 'phone';
  const agentName = showDesktop ? desktopAgent : employee.name;
  const previewContent = showProof ? <ProofPreview /> : (
    <div className="home-tour-work">
      <span>Release QA</span>
      <strong>{device.kind === 'phone' ? 'Mobile preview' : 'Release preview'}</strong>
      <p>{owner === 'you' ? 'Open the proof to check the result.' : `${agentName} is reviewing this device.`}</p>
      <button type="button" disabled={owner !== 'you'} onClick={() => setShowProof(true)}>Open proof</button>
    </div>
  );

  const selectors = (
    <HomeTourContextSelectors employee={employee} deviceId={deviceId}
        onEmployee={option => { setEmployee(option); setDeviceId(option.devices[0].deviceId); resetControl(); }}
        onDevice={id => { setDeviceId(id); resetControl(); }} />
  );

  return (
    <div className="home-tour-controls">
      <div className="home-tour-screen" data-device={device.kind}>
        <div className="home-tour-screen-bar"><span>{device.displayName}</span><span>Demo session</span></div>
        {showDesktop ? (
          <HomeSharedDesktop platform={device.deviceId === 'jules-windows' ? 'windows' : 'mac'} humanControls={owner === 'you'} employeeName={employee.name} composerContext={selectors} windowAddress="northline.example/checkout">
            {previewContent}
          </HomeSharedDesktop>
        ) : device.deviceId === 'maya-iphone' ? (
          <div className="home-tour-phone-control">
            <PhoneDemoFrame label="iPhone 17 device control">
              <div className="home-tour-phone-app">
                <header className="home-tour-phone-title"><img src={aglitIosIcon} width={20} height={20} alt="" /><strong>Live session</strong></header>
                {previewContent}
              </div>
              <span className="home-tour-home-indicator" aria-hidden="true" />
            </PhoneDemoFrame>
          </div>
        ) : previewContent}
      </div>
      {!showDesktop && <HomeStreamComposer employeeName={employee.name}>{selectors}</HomeStreamComposer>}
      <div className="home-tour-control-bar">
        <span role="status">{owner === 'you' ? 'You have control' : `${agentName} has control`}</span>
        <button type="button" onClick={() => owner === 'you' ? resetControl() : setOwner('you')}>
          {owner === 'you' ? 'Return control' : 'Take control'}
        </button>
      </div>
    </div>
  );
}

type PhoneView = 'Lock screen' | 'Tasks' | 'Computer' | 'Proof' | 'Approval';

const todoNotificationActions = [
  { label: 'Reply', submit: 'Send', placeholder: 'Type your reply...' },
  { label: 'Reopen Todo', submit: 'Reopen', placeholder: 'Reason required…' },
  { label: 'Add Todo', submit: 'Add', placeholder: 'Add one or more todos…' },
  { label: 'Send Clarification', submit: 'Send', placeholder: 'Clarify what the agent should do…' },
] as const;

function PhoneDemo() {
  const [view, setView] = useState<PhoneView>('Lock screen');
  const [expanded, setExpanded] = useState<'proof' | 'approval' | null>(null);
  const [todoAction, setTodoAction] = useState<(typeof todoNotificationActions)[number] | null>(null);
  const [todoActionStatus, setTodoActionStatus] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'Approved' | 'Rejected' | null>(null);
  const lockScreen = view === 'Lock screen';
  const notificationViews = { proof: 'Proof', approval: 'Approval' } as const;

  function navigate(next: PhoneView) {
    setExpanded(null);
    setTodoAction(null);
    setRejecting(false);
    setReason('');
    setView(next);
  }

  function decide(result: 'Approved' | 'Rejected') {
    setDecision(result);
    navigate('Approval');
  }

  return (
    <div className="home-tour-phone-demo">
      <PhoneDemoFrame label="Interactive iPhone preview" lockScreen={lockScreen}>
          {lockScreen ? (
            <div className="home-tour-lock">
              <div className="home-tour-clock" aria-hidden="true">
                <LockKeyhole size={15} /><span>Tuesday, November 17</span><strong>9:41</strong>
              </div>
              <div className="home-tour-notification-stack" aria-label="Aglit notifications">
                {tourNotifications.map(item => {
                  const open = expanded === item.id;
                  function showActions() {
                    setExpanded(item.id);
                    setRejecting(false);
                    setTodoAction(null);
                    setReason('');
                  }
                  return (
                    <article key={item.id} className="home-tour-notification" data-expanded={open}>
                      <img className="home-tour-notification-icon" src={aglitIosIcon} width={23} height={23} alt="" />
                      <button type="button" className="home-tour-notification-open"
                        aria-expanded={open}
                        onClick={() => open ? setExpanded(null) : showActions()}
                        onContextMenu={event => { event.preventDefault(); showActions(); }}>
                        <span className="home-tour-notification-copy">
                          <span className="home-tour-notification-meta"><span>Aglit AI</span><span>{item.time}</span></span>
                          <strong>{item.id === 'approval' && decision ? 'Approval resolved' : item.title}</strong>
                          <span>{item.id === 'approval' && decision ? decision : item.description}</span>
                        </span>
                        {item.id === 'proof' && !open && <img className="home-tour-notification-preview" src={checkoutProof} alt="" />}
                      </button>
                      {open && item.id === 'proof' && <>
                        <button type="button" className="home-tour-notification-attachment"
                          aria-label="Open proof" onClick={() => navigate(notificationViews[item.id])}>
                          <img className="tour-proof-attachment" src={checkoutProof} alt="Screenshot attached to the completed todo" />
                        </button>
                        <div className="home-tour-notification-actions">
                          {todoAction ? (
                            <form onSubmit={event => {
                              event.preventDefault();
                              if (!reason.trim()) return;
                              setTodoActionStatus(todoAction.label + ' recorded in the demo.');
                              navigate('Proof');
                            }}>
                              <input value={reason} required aria-label={todoAction.label} placeholder={todoAction.placeholder}
                                onChange={event => setReason(event.target.value)} />
                              <div><button type="button" onClick={showActions}>Cancel</button><button type="submit">{todoAction.submit}</button></div>
                            </form>
                          ) : todoNotificationActions.map(action => (
                            <button key={action.label} type="button" onClick={() => setTodoAction(action)}>{action.label}</button>
                          ))}
                        </div>
                      </>}
                      {open && item.id === 'approval' && (
                        <div className="home-tour-notification-actions">
                          {decision ? <button type="button" onClick={() => navigate('Approval')}>Open request</button> : rejecting ? (
                            <form onSubmit={event => {
                              event.preventDefault();
                              if (!reason.trim()) return;
                              setDecision('Rejected');
                              setExpanded(null);
                            }}>
                              <input value={reason} required aria-label="Rejection reason"
                                placeholder="Type a rejection reason…" onChange={event => setReason(event.target.value)} />
                              <div><button type="button" onClick={showActions}>Cancel</button><button type="submit">Reject</button></div>
                            </form>
                          ) : <>
                            <button type="button" onClick={() => { setDecision('Approved'); setExpanded(null); }}>Approve</button>
                            <button type="button" data-destructive="true" onClick={() => setRejecting(true)}>Reject</button>
                            <button type="button" onClick={() => navigate('Approval')}>Open request</button>
                          </>}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          ) : view === 'Computer' ? (
            <div className="home-tour-phone-app home-tour-phone-app--computer">
              <HomePhoneComputerDemo onBack={() => navigate('Lock screen')} />
            </div>
          ) : (
            <div className="home-tour-phone-app">
              <header className="home-tour-phone-title">
                <button type="button" aria-label="Back to notifications" onClick={() => navigate('Lock screen')}><ChevronLeft size={20} /></button>
                <img src={aglitIosIcon} width={20} height={20} alt="" /><strong>{view === 'Tasks' ? 'Tasks' : tourTask.title}</strong>
              </header>
              <div className="home-tour-phone-content">
                {view === 'Proof' && <>
                  {todoActionStatus && <p role="status">{todoActionStatus}</p>}
                  <ProofPreview />
                  <img className="tour-proof-attachment" src={checkoutProof} alt="Sample checkout confirmation for two notebooks" />
                </>}
                {view === 'Approval' && (
                  <div className="home-tour-approval">
                    <h4>Approval requested</h4>
                    <ApprovalRequestFallback args={{ action: 'Open release preview', device: 'MacBook Pro' }} />
                    {rejecting ? <form className="home-tour-approval-reject" onSubmit={event => { event.preventDefault(); decide('Rejected'); }}>
                      <label htmlFor="tour-in-app-rejection">Rejection reason</label>
                      <input id="tour-in-app-rejection" required value={reason} onChange={event => setReason(event.target.value)} />
                      <button type="submit">Reject</button>
                    </form> : <div className="home-tour-approval-actions">
                      {decision ? <strong role="status">{decision}</strong> : <>
                        <button type="button" onClick={() => setRejecting(true)}>Reject</button>
                        <button type="button" onClick={() => decide('Approved')}>Approve</button>
                      </>}
                    </div>}
                  </div>
                )}
                {view === 'Tasks' && <HomeDevTaskDemo />}
              </div>
            </div>
          )}
          <button type="button" className="home-tour-home-indicator" aria-label="Return to iPhone lock screen" onClick={() => navigate('Lock screen')} />
      </PhoneDemoFrame>
      <nav className="home-tour-phone-nav" aria-label="Try another phone view">
        {(['Lock screen', 'Tasks', 'Computer'] as const).map(option => (
          <button type="button" key={option} aria-pressed={view === option || (option === 'Lock screen' && (view === 'Approval' || view === 'Proof'))}
            onClick={() => navigate(option)}>{option}</button>
        ))}
      </nav>
    </div>
  );
}

function TeamCollaborationDemo() {
  return (
    <div className="home-tour-team-demo">
      <div className="home-tour-team-panel"><ControlDemo /></div>
      <HomeTourTeamMembers />
    </div>
  );
}

export function HomeProductTour() {
  const [active, setActive] = useState(chapters[0].id);
  // This section mounts lazily, after the browser's first fragment navigation.
  useEffect(() => {
    if (window.location.hash === '#tour-workspace') {
      document.getElementById('tour-workspace')?.scrollIntoView({block: 'start'});
    }
  }, []);
  useEffect(() => {
    if (!window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) setActive(entry.target.id);
      }
    }, { rootMargin: '-20% 0px -58% 0px' });
    for (const { id } of chapters) {
      const element = document.getElementById(id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);
  return (
    <section className="home-product-tour" id="example-workflow" aria-label="Product walkthrough">
      <nav className="home-tour-chapters" aria-label="Workflow chapters">
        {chapters.map(chapter => (
          <a key={chapter.id} href={`#${chapter.id}`} aria-current={active === chapter.id ? 'location' : undefined}
            onClick={() => setActive(chapter.id)}>{chapter.label}</a>
        ))}
      </nav>
      <section className="home-tour-chapter home-tour-chapter--workspace" id="tour-workspace" aria-labelledby="tour-workspace-title">
        <div className="home-tour-copy">
          <h3 id="tour-workspace-title">Try four agents at once</h3>
          <p>Choose a suggestion or type a request in any chat. Open the desktop, browser or terminal to see what changed.</p>
        </div>
        <div className="home-tour-stage"><HomeWorkspaceDemo /></div>
        <HomeNextSection {...tourChapters.tasks} />
      </section>
      <section className="home-tour-chapter" id="tour-tasks" aria-labelledby="tour-tasks-title">
        <div className="home-tour-copy">
          <h3 id="tour-tasks-title">{tourChapters.tasks.label}</h3>
          <p>See the checklist update as your agent reviews checkout and attaches proof.</p>
        </div>
        <div className="home-tour-stage home-tour-stage--task"><HomeDevTaskDemo animate /></div>
        <HomeNextSection {...tourChapters.team} />
      </section>
      <section className="home-tour-chapter" id="tour-desktop" aria-labelledby="tour-desktop-title">
        <div className="home-tour-copy">
          <h3 id="tour-desktop-title">{tourChapters.team.label}</h3>
          <p>Work on the same device with teammates and agents, or review who has access to your team.</p>
        </div>
        <div className="home-tour-stage"><TeamCollaborationDemo /></div>
        <HomeNextSection {...tourChapters.phone} />
      </section>
      <section className="home-tour-chapter home-tour-chapter--anywhere" id="tour-phone" aria-labelledby="tour-phone-title">
        <div className="home-tour-copy">
          <h3 id="tour-phone-title">{tourChapters.phone.label}</h3>
          <p>Open proof, respond to approvals, or take control from your phone. The Zero Trust Relay keeps supported session traffic end-to-end encrypted, and each enrolled device checks access locally.</p>
          <a href="/blog/private-tunnels-2fa-end-to-end-encryption">Read about encryption and device verification</a>
        </div>
        <div className="home-tour-stage home-tour-stage--phone home-tour-anywhere">
          <PhoneDemo />
          <HomeRelayDemo />
        </div>
        <HomeNextSection {...tourChapters.swarm} />
      </section>
      <section className="home-tour-chapter" id="tour-swarm" aria-labelledby="tour-swarm-title">
        <div className="home-tour-copy">
          <h3 id="tour-swarm-title">{tourChapters.swarm.label}</h3>
          <p>Virtual Employees share a project and sync their work across devices, preserving overlapping edits for recovery. Add devices as your workload grows and distribute tasks across available workers.</p>
          <a className="home-tour-detail-link" href="/blog/multi-agent-development-real-devices-hmr-tailscale">How we build Aglit with Dev Swarm</a>
        </div>
        <div className="home-tour-stage"><HomeSwarmDemo /></div>
        <HomeNextSection {...tourChapters.pipelines} />
      </section>
      <HomeTourPipelines title={tourChapters.pipelines.label}>
        <HomeNextSection id="try-aglit" label="Put your first virtual employee to work" />
      </HomeTourPipelines>
    </section>
  );
}

export function HomeSandboxPreview() {
  return <HomeTourSandbox PhoneFrame={PhoneDemoFrame} />;
}
