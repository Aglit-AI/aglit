import { useId, useState } from 'react';
import { Globe, Headphones, ImageIcon, Monitor, ShieldCheck, Terminal } from 'lucide-react';
import { ChatCard, ChatComposerSendIcon, ChatParticipantAvatar, getChatCardBubbleClass, NewChatComposerFrame, StreamPreviewThumbnailFrame } from '@aglit-ai/runtime-ui/homepage-demo';
import checkoutProof from './homepage-checkout-proof.jpg';
import { homeConversationExamples, HomeVoiceDemo } from './HomeConversationDemo';
import { HomeSharedDesktop } from './HomeSharedDesktop';
import { HomeTourDialog } from './HomeTourDialog';
import { tourEmployees } from './homepageTourFixtures';
import './HomeWorkspaceDemo.css';

const streams = [
  { name: 'Desktop', icon: Monitor },
  { name: 'Terminal', icon: Terminal },
  { name: 'Browser', icon: Globe },
] as const;

type StreamName = (typeof streams)[number]['name'];

export function HomeWorkspaceDemo() {
  return (
    <div className="tour-workspace aglit-remote-chat-light-theme">
      {tourEmployees.map((employee, index) => (
        <WorkspaceChat key={employee.id} initialIndex={index} />
      ))}
    </div>
  );
}

function WorkspaceMessage({ author, kind, children }: {
  author: string;
  kind: 'user' | 'reply';
  children: string;
}) {
  return (
    <ChatCard kind={kind} className={getChatCardBubbleClass(kind)}>
      <div className="tour-message-author">
        <ChatParticipantAvatar name={author} compact />
        <strong>{author}</strong>
      </div>
      <p>{children}</p>
    </ChatCard>
  );
}

function WorkspaceChat({ initialIndex }: { initialIndex: number }) {
  const streamId = useId();
  const employee = tourEmployees[initialIndex];
  const deviceId = employee.devices[initialIndex]?.deviceId ?? employee.devices[0].deviceId;
  const device = employee.devices.find(option => option.deviceId === deviceId) ?? employee.devices[0];
  const chat = homeConversationExamples[initialIndex];
  const [view, setView] = useState<StreamName | 'Voice' | 'Proof' | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [receipt, setReceipt] = useState(false);
  const [ranChecks, setRanChecks] = useState(false);

  function toggleView(next: StreamName | 'Voice' | 'Proof') {
    setView(current => current === next ? null : next);
  }

  const checkout = (
    <div className="tour-demo-shop">
      <span className="tour-shop-brand">Northline</span>
      {receipt ? (
        <div role="status"><h4>Order confirmed</h4><p>Sample order for {quantity} {quantity === 1 ? 'notebook' : 'notebooks'}.</p>
          <button type="button" onClick={() => setReceipt(false)}>Back to checkout</button></div>
      ) : (
        <><h4>Checkout</h4><p>Field notebook <span>${24 * quantity}.00</span></p>
          <label>Quantity <select value={quantity} onChange={event => setQuantity(Number(event.target.value))}>
            <option>1</option><option>2</option><option>3</option>
          </select></label>
          <button type="button" onClick={() => setReceipt(true)}>Place demo order</button></>
      )}
    </div>
  );

  return (
    <section className="tour-workspace-thread aglit-web-mini-chat" aria-label={employee.name + ' conversation'}>
      <header>
        <ChatParticipantAvatar name={employee.name} compact />
        <div><strong>{employee.name}</strong><small>{device.displayName}</small></div>
      </header>
      <div className="tour-stream-thumbnails" role="group" aria-label={employee.name + ' stream thumbnails'}>
        {streams.map(({ name, icon: StreamIcon }) => {
          const label = name;
          const Icon = StreamIcon;
          return (
          <button key={name} type="button" aria-label={`${label} stream for ${employee.name}`}
            aria-haspopup="dialog" onClick={() => toggleView(name)}>
            <StreamPreviewThumbnailFrame className="tour-stream-thumbnail" label={label} icon={<Icon size={10} />}
              selected={view === name}>
              <div className="tour-stream-visual" data-kind={name} aria-hidden="true">
                {name === 'Terminal' ? (
                  <code>$ pnpm test<br />{ranChecks ? '✓ 2 checks passed' : '› checkout'}</code>
                ) : <img src={checkoutProof} alt="" />}
              </div>
            </StreamPreviewThumbnailFrame>
          </button>
          );
        })}
      </div>
      {view && (
        <HomeTourDialog id={streamId} title={`${view} · ${device.displayName}`} closeLabel="Close stream preview"
          onDismiss={() => setView(null)}>
          <div className="tour-workspace-stream" data-view={view}>
          {view === 'Desktop' && (
            <HomeSharedDesktop platform={device.deviceId === 'jules-windows' ? 'windows' : 'mac'} humanControls={false} showComposer={false} windowAddress="northline.example/checkout">
              {checkout}
            </HomeSharedDesktop>
          )}
          {view === 'Browser' && checkout}
          {view === 'Terminal' && (
            <div className="tour-terminal">
              <code>$ pnpm test checkout</code>
              <div role="status">{ranChecks ? <><span>✓ Quantity updates the total</span><span>✓ Submitting shows confirmation</span><span>2 checks passed</span></> : <span>Ready to run the sample checks.</span>}</div>
              <button type="button" onClick={() => setRanChecks(true)}>{ranChecks ? 'Run again' : 'Run sample checks'}</button>
            </div>
          )}
          {view === 'Voice' && <HomeVoiceDemo selected={initialIndex} />}
          {view === 'Proof' && <img className="tour-dialog-proof" src={checkoutProof} alt="Sample checkout confirmation" />}
          </div>
        </HomeTourDialog>
      )}
      <div className="tour-workspace-messages">
        <WorkspaceMessage kind="user" author="You">{chat.prompt}</WorkspaceMessage>
        <WorkspaceMessage kind="reply" author={employee.name}>{chat.response}</WorkspaceMessage>
        <button type="button" className="tour-workspace-proof" aria-haspopup="dialog" onClick={() => toggleView('Proof')}>
          <ImageIcon size={15} aria-hidden="true" /> Screenshot
        </button>
      </div>
      <div className="tour-workspace-composer" role="group" aria-label="Chat composer preview">
        <NewChatComposerFrame className="tour-composer-surface">
          <input aria-label={`Message ${employee.name}`} placeholder={`Message ${employee.name}…`} readOnly />
          <button type="button" aria-label="Send message" disabled><ChatComposerSendIcon size={16} /></button>
        </NewChatComposerFrame>
        <button type="button" className="tour-workspace-voice-toggle" aria-label={`Voice preview for ${employee.name}`}
          aria-haspopup="dialog" onClick={() => toggleView('Voice')}><Headphones size={15} /></button>
      </div>
    </section>
  );
}

export function HomeRelayDemo() {
  const [host, setHost] = useState<'mac' | 'windows' | 'phone'>('mac');
  const devices = [['mac', 'MacBook Pro'], ['windows', 'Windows PC'], ['phone', 'Mac mini']] as const;
  const selectedHost = devices.find(([id]) => id === host)?.[1];
  return (
    <div className="tour-relay tour-relay-topology">
      <div className="tour-relay-map" aria-label="Encrypted route between your device and the selected trusted device">
        <div className="tour-relay-origin"><span className="tour-relay-node"><Monitor size={22} aria-hidden="true" /></span><strong>Your device</strong><small>Encrypts at the endpoint</small></div>
        <div className="tour-relay-line" aria-hidden="true" />
        <div className="tour-relay-hub"><span className="tour-relay-cube" aria-hidden="true"><i /><i /><i /></span><strong>Relay</strong><small>Ciphertext in transit</small></div>
        <div className="tour-relay-line tour-relay-outbound" aria-hidden="true" />
        <div className="tour-relay-devices" role="group" aria-label="Choose a trusted device">
          {devices.map(([id, name]) => <button type="button" key={id} aria-pressed={host === id} onClick={() => setHost(id)}>
            <ShieldCheck size={14} aria-hidden="true" />
            <span>{name}</span>
          </button>)}
        </div>
      </div>
      <p className="tour-relay-route"><strong>End-to-end encrypted</strong><span>Your device ↔ {selectedHost}</span></p>
    </div>
  );
}
