import { useEffect, useId, useState, type ReactNode } from 'react';
import { BatteryFull, ChevronDown, ChevronLeft, LockKeyhole, Signal, Wifi } from 'lucide-react';
import aglitIosIcon from '../../../mobile-app/assets/icon-ios.png';
import { ApprovalRequestFallback, AssignedDevicePicker, EmployeeSelectorTriggerContent, MobileDraggableActionRail } from '@aglit-ai/runtime-ui/homepage-demo';
import { HomeDevTaskDemo } from './HomeDevTaskDemo';
import { HomeRelayDemo, HomeWorkspaceDemo } from './HomeWorkspaceDemo';
import { HomeTourPipelines, HomeTourSandbox, HomeTourTeamMembers } from './HomeTourOperations';
import { HomeSwarmDemo } from './HomeSwarmDemo';
import checkoutProof from './homepage-checkout-proof.jpg';
import { desktopAgent, HomeSharedDesktop } from './HomeSharedDesktop';
import { tourEmployees, tourNotifications, tourTask } from './homepageTourFixtures';
import './HomeProductTour.css';

const tourChapters = {
  workspace: { id: 'tour-workspace', label: 'Control Your Devices' },
  tasks: { id: 'tour-tasks', label: 'Task Management' },
  team: { id: 'tour-desktop', label: 'Team Collaboration' },
  phone: { id: 'tour-phone', label: 'Anywhere Access' },
  swarm: { id: 'tour-swarm', label: 'Dev Swarm' },
  relay: { id: 'tour-relay', label: 'Zero Trust Relay' },
  sandbox: { id: 'download-sandbox', label: 'Sandboxed Computers' },
  pipelines: { id: 'pipelines', label: 'CD Pipelines' },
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

function ControlDemo({ mobile = false }: { mobile?: boolean }) {
  const menuId = useId();
  const [employee, setEmployee] = useState(tourEmployees[0]);
  const [deviceId, setDeviceId] = useState(employee.devices[0].deviceId);
  const [employeeMenu, setEmployeeMenu] = useState(false);
  const [owner, setOwner] = useState<'employee' | 'you'>('employee');
  const [showProof, setShowProof] = useState(false);
  const [inputMode, setInputMode] = useState<'Tap' | 'Scroll'>('Tap');
  const device = employee.devices.find(option => option.deviceId === deviceId) ?? employee.devices[0];

  function resetControl() {
    setOwner('employee');
    setShowProof(false);
    setInputMode('Tap');
  }

  const showDesktop = !mobile && device.kind !== 'phone';
  const agentName = showDesktop ? desktopAgent : employee.name;
  const previewContent = showProof ? <ProofPreview /> : (
    <div className="home-tour-work">
      <span>Release QA</span>
      <strong>{device.kind === 'phone' ? 'Mobile checkout' : 'Checkout review'}</strong>
      <p>{owner === 'you' ? (mobile && inputMode === 'Scroll' ? 'Scroll mode selected. Tap to open proof.' : 'Open the proof to check the result.') : `${agentName} is reviewing this device.`}</p>
      <button type="button" disabled={owner !== 'you' || (mobile && inputMode === 'Scroll')} onClick={() => setShowProof(true)}>Open proof</button>
    </div>
  );

  return (
    <div className={`home-tour-controls${mobile ? ' home-tour-controls--mobile' : ''}`}>
      <div className="home-tour-selector-row">
        <div className="home-tour-employee" onKeyDown={event => {
          if (event.key === 'Escape' && employeeMenu) {
            setEmployeeMenu(false);
            document.getElementById(`${menuId}-trigger`)?.focus();
          }
        }}>
          <button id={`${menuId}-trigger`} type="button" aria-label="Select employee" aria-expanded={employeeMenu}
            aria-controls={menuId} className="home-tour-employee-trigger" onClick={() => setEmployeeMenu(open => !open)}>
            <EmployeeSelectorTriggerContent label={employee.name} open={employeeMenu} />
          </button>
          <div id={menuId} className="home-tour-employee-options" hidden={!employeeMenu}>
            {tourEmployees.map(option => (
              <button key={option.id} type="button" aria-pressed={option === employee} onClick={() => {
                setEmployee(option);
                setDeviceId(option.devices[0].deviceId);
                resetControl();
                setEmployeeMenu(false);
                document.getElementById(`${menuId}-trigger`)?.focus();
              }}>{option.name}</button>
            ))}
          </div>
        </div>
        <AssignedDevicePicker devices={employee.devices} selectedId={deviceId} onSelect={id => {
          setDeviceId(id);
          resetControl();
        }}>{device.displayName}</AssignedDevicePicker>
      </div>
      <div className="home-tour-screen" data-device={device.kind}>
        <div className="home-tour-screen-bar"><span>{device.displayName}</span><span>Demo session</span></div>
        {showDesktop ? (
          <HomeSharedDesktop platform={device.deviceId === 'jules-windows' ? 'windows' : 'mac'} humanControls={owner === 'you'}>
            {previewContent}
          </HomeSharedDesktop>
        ) : !mobile && device.deviceId === 'maya-iphone' ? (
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
      {mobile && owner === 'you' && (
        <MobileDraggableActionRail>
          {(['Tap', 'Scroll'] as const).map(mode => (
            <button key={mode} type="button" aria-pressed={inputMode === mode} onClick={() => setInputMode(mode)}>{mode}</button>
          ))}
          <button type="button" onClick={() => setShowProof(false)}>Home</button>
        </MobileDraggableActionRail>
      )}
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

export function PhoneDemoFrame({ label, lockScreen = false, children }: {
  label: string;
  lockScreen?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="home-tour-phone" data-screen={lockScreen ? 'lock' : 'app'} role="group" aria-label={label}>
      <div className="home-tour-phone-screen">
        <div className="home-tour-island" aria-hidden="true" />
        <div className="home-tour-phone-status" aria-hidden="true">
          <span>{lockScreen ? '' : '9:41'}</span>
          <span><Signal size={14} /><Wifi size={13} /><BatteryFull size={18} /></span>
        </div>
        {children}
      </div>
    </div>
  );
}

function PhoneDemo() {
  const [view, setView] = useState<PhoneView>('Lock screen');
  const [expanded, setExpanded] = useState(false);
  const [proofExpanded, setProofExpanded] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'Approved' | 'Rejected' | null>(null);
  const lockScreen = view === 'Lock screen';
  const notificationViews = { proof: 'Proof', approval: 'Approval' } as const;

  function navigate(next: PhoneView) {
    setExpanded(false);
    setProofExpanded(false);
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
                {tourNotifications.map(item => (
                  <article key={item.id} className={item.id === 'proof' ? 'home-tour-notification home-tour-proof-notification' : 'home-tour-notification'}>
                    <img className="home-tour-notification-icon" src={aglitIosIcon} width={23} height={23} alt="" />
                    <button type="button" className="home-tour-notification-open" onClick={() => navigate(notificationViews[item.id])}
                      onContextMenu={item.id === 'approval' && !decision ? event => { event.preventDefault(); setExpanded(true); } : undefined}>
                      <span className="home-tour-notification-copy">
                        <span className="home-tour-notification-meta"><span>Aglit AI</span><span>{item.time}</span></span>
                        <strong>{item.id === 'approval' && decision ? 'Approval resolved' : item.title}</strong>
                        <span>{item.id === 'approval' && decision ? decision : item.description}</span>
                      </span>
                    </button>
                    {item.id === 'proof' && <>
                      <button type="button" className="home-tour-notification-more" aria-label="Expand checkout proof" aria-expanded={proofExpanded}
                        onClick={() => setProofExpanded(open => !open)}><ChevronDown size={15} aria-hidden="true" /></button>
                      {proofExpanded && <div className="home-tour-notification-actions">
                        <img className="tour-proof-attachment" src={checkoutProof} alt="Sample checkout confirmation for two notebooks" />
                        <button type="button" onClick={() => navigate('Proof')}>Open proof</button>
                      </div>}
                    </>}
                    {item.id === 'approval' && !decision && (
                      <>
                        <button type="button" className="home-tour-notification-more" aria-label="Show approval actions"
                          aria-expanded={expanded} onClick={() => { setExpanded(open => !open); setRejecting(false); }}>
                          <ChevronDown size={15} aria-hidden="true" />
                        </button>
                        {expanded && <div className="home-tour-notification-actions">
                          {rejecting ? <form onSubmit={event => { event.preventDefault(); decide('Rejected'); }}>
                            <label htmlFor="tour-rejection-reason">Rejection reason</label>
                            <input id="tour-rejection-reason" value={reason} required onChange={event => setReason(event.target.value)} placeholder="Type a rejection reason…" />
                            <button type="submit">Reject</button>
                          </form> : <>
                            <button type="button" onClick={() => decide('Approved')}>Approve</button>
                            <button type="button" onClick={() => setRejecting(true)}>Reject</button>
                          </>}
                        </div>}
                      </>
                    )}
                  </article>
                ))}
              </div>
            </div>
          ) : (
            <div className="home-tour-phone-app">
              <header className="home-tour-phone-title">
                <button type="button" aria-label="Back to notifications" onClick={() => navigate('Lock screen')}><ChevronLeft size={20} /></button>
                <img src={aglitIosIcon} width={20} height={20} alt="" /><strong>{view === 'Computer' ? 'Live session' : view === 'Tasks' ? 'Tasks' : tourTask.title}</strong>
              </header>
              <div className="home-tour-phone-content">
                {view === 'Proof' && <>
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
                {view === 'Computer' && <ControlDemo mobile />}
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
  const [view, setView] = useState<'control' | 'members'>('control');
  return (
    <div className="home-tour-team-demo">
      <div className="home-tour-team-views" role="group" aria-label="Team Collaboration views">
        <button type="button" aria-pressed={view === 'control'} onClick={() => setView('control')}>Shared control</button>
        <button type="button" aria-pressed={view === 'members'} onClick={() => setView('members')}>Members and access</button>
      </div>
      <div hidden={view !== 'control'} className="home-tour-stage home-tour-stage--desktop"><ControlDemo /></div>
      <div hidden={view !== 'members'} className="home-tour-stage"><HomeTourTeamMembers /></div>
    </div>
  );
}

export function HomeProductTour() {
  const [active, setActive] = useState(chapters[0].id);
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
    <section className="home-product-tour" id="example-workflow" aria-labelledby="home-tour-title">
      <header className="home-tour-heading">
        <h2 id="home-tour-title">See the whole workflow.</h2>
        <p>Follow a task from the first check to the final approval. Try it with sample data.</p>
      </header>
      <nav className="home-tour-chapters" aria-label="Workflow chapters">
        {chapters.map(chapter => (
          <a key={chapter.id} href={`#${chapter.id}`} aria-current={active === chapter.id ? 'location' : undefined}
            onClick={() => setActive(chapter.id)}>{chapter.label}</a>
        ))}
      </nav>
      <section className="home-tour-chapter home-tour-chapter--workspace" id="tour-workspace" aria-labelledby="tour-workspace-title">
        <div className="home-tour-copy">
          <h3 id="tour-workspace-title">{tourChapters.workspace.label}</h3>
          <p>Switch between conversations, open a browser, terminal, or desktop stream, or play a sample voice response.</p>
        </div>
        <HomeWorkspaceDemo />
      </section>
      <section className="home-tour-chapter" id="tour-tasks" aria-labelledby="tour-tasks-title">
        <div className="home-tour-copy">
          <h3 id="tour-tasks-title">{tourChapters.tasks.label}</h3>
          <p>See the checklist update as your agent reviews checkout and attaches proof.</p>
        </div>
        <div className="home-tour-stage home-tour-stage--task"><HomeDevTaskDemo animate /></div>
      </section>
      <section className="home-tour-chapter" id="tour-desktop" aria-labelledby="tour-desktop-title">
        <div className="home-tour-copy">
          <h3 id="tour-desktop-title">{tourChapters.team.label}</h3>
          <p>Work on the same device with teammates and agents, or review who has access to your team.</p>
        </div>
        <TeamCollaborationDemo />
      </section>
      <section className="home-tour-chapter" id="tour-phone" aria-labelledby="tour-phone-title">
        <div className="home-tour-copy">
          <h3 id="tour-phone-title">{tourChapters.phone.label}</h3>
          <p>Open proof from a notification, respond to an approval, or take control of a computer.</p>
        </div>
        <div className="home-tour-stage home-tour-stage--phone"><PhoneDemo /></div>
      </section>
      <section className="home-tour-chapter" id="tour-swarm" aria-labelledby="tour-swarm-title">
        <div className="home-tour-copy">
          <h3 id="tour-swarm-title">{tourChapters.swarm.label}</h3>
          <p>Three agents share the project and work concurrently. Sync their edits, inspect the overlap, and open the proof behind each change.</p>
        </div>
        <HomeSwarmDemo />
      </section>
      <section className="home-tour-chapter" id="tour-relay" aria-labelledby="tour-relay-title">
        <div className="home-tour-copy">
          <h3 id="tour-relay-title">{tourChapters.relay.label}</h3>
          <p>Choose an enrolled destination. Supported session traffic stays encrypted between the devices, and each destination checks trust locally.</p>
          <a href="/blog/private-tunnels-2fa-end-to-end-encryption">Read about end-to-end encryption and device verification</a>
        </div>
        <HomeRelayDemo />
      </section>
      <HomeTourSandbox title={tourChapters.sandbox.label} PhoneFrame={PhoneDemoFrame} />
      <HomeTourPipelines title={tourChapters.pipelines.label} />
    </section>
  );
}
