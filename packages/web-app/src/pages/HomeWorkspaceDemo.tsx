import { useId, useState } from 'react';
import { ChevronDown, Columns2, Globe, Headphones, MessageCircle, Monitor, ShieldCheck, Terminal } from 'lucide-react';
import { ChatCard, ChatComposerSendIcon, ChatParticipantAvatar, getChatCardBubbleClass, NewChatComposerFrame } from '@aglit-ai/runtime-ui/homepage-demo';
import checkoutProof from './homepage-checkout-proof.jpg';
import { homeConversationExamples, HomeVoiceDemo } from './HomeConversationDemo';
import { HomeSharedDesktop } from './HomeSharedDesktop';
import './HomeWorkspaceDemo.css';

const resources = [
  { name: 'Desktop', icon: Monitor },
  { name: 'Browser', icon: Globe },
  { name: 'Terminal', icon: Terminal },
  { name: 'Voice', icon: Headphones },
] as const;

export function HomeWorkspaceDemo() {
  const [active, setActive] = useState(0);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherId = useId();
  const [showMultiple, setShowMultiple] = useState(false);

  return (
    <div className="tour-workspace aglit-remote-chat-light-theme" data-multi={showMultiple}>

      <div className="tour-workspace-sessions">
        {homeConversationExamples.map((chat, index) => (
          <div key={chat.title} hidden={!showMultiple && active !== index}>
            <WorkspaceChat chat={chat} index={index} active={showMultiple || active === index} />
          </div>
        ))}
      </div>
      <nav className="tour-chat-dock" aria-label="Open chats">
        {homeConversationExamples.map((chat, index) => (
          <button key={chat.title} type="button" aria-label={`Open ${chat.title}`}
            aria-pressed={!showMultiple && active === index} onClick={() => { setActive(index); setShowMultiple(false); }}>
            <MessageCircle size={14} aria-hidden="true" /><span>{chat.title}</span>
          </button>
        ))}
        <button type="button" aria-pressed={showMultiple} onClick={() => setShowMultiple(value => !value)}>
          <Columns2 size={14} aria-hidden="true" />Multi Chat
        </button>
        <div className="tour-chat-switcher">
          <button type="button" aria-label="Recent chats" aria-expanded={switcherOpen} aria-controls={switcherId}
            onClick={() => setSwitcherOpen(value => !value)}>
            <MessageCircle size={15} aria-hidden="true" /><span>Chat</span><ChevronDown size={13} aria-hidden="true" />
          </button>
          <div id={switcherId} className="tour-recent-chats" hidden={!switcherOpen}>
            <strong>Recent chats</strong>
            {homeConversationExamples.map((chat, index) => (
              <button key={chat.title} type="button" aria-pressed={active === index}
                onClick={() => { setActive(index); setShowMultiple(false); setSwitcherOpen(false); }}>
                <span>{chat.title}</span><small>{chat.agent}</small>
              </button>
            ))}
          </div>
        </div>
      </nav>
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

function WorkspaceChat({ chat, index, active }: {
  chat: (typeof homeConversationExamples)[number];
  index: number;
  active: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<string[]>([]);
  const [view, setView] = useState<(typeof resources)[number]['name']>('Desktop');
  const [quantity, setQuantity] = useState(1);
  const [receipt, setReceipt] = useState(false);
  const [ranChecks, setRanChecks] = useState(false);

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
    <div className="tour-workspace-stage">
      <section className="tour-resource" aria-label={view + ' preview'}>
        <div className="tour-resource-tabs" role="group" aria-label="Live streams">
          <span className="tour-resource-device">{chat.device}</span>
          {resources.map(({ name, icon: Icon }) => (
            <button key={name} type="button" aria-pressed={view === name} onClick={() => setView(name)}>
              <Icon size={15} aria-hidden="true" />{name}
            </button>
          ))}
        </div>
        <div className="tour-workspace-stream" data-view={view}>
          {view === 'Desktop' && (
            <HomeSharedDesktop platform={index === 0 ? 'mac' : 'windows'} humanControls={false} showComposer={false}>
              <div className="tour-browser-address">northline.example/checkout</div>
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
          {active && view === 'Voice' && <HomeVoiceDemo selected={index} />}
        </div>
      </section>
      <section className="tour-workspace-thread aglit-web-mini-chat" aria-label={chat.title + ' conversation'}>
        <header><ChatParticipantAvatar name={chat.agent} compact /><strong>{chat.title}</strong><span>{chat.agent}</span></header>
        <div className="tour-workspace-messages">
          <WorkspaceMessage kind="user" author="You">{chat.prompt}</WorkspaceMessage>
          <WorkspaceMessage kind="reply" author={chat.agent}>{chat.response}</WorkspaceMessage>
          <button type="button" className="tour-workspace-proof" onClick={() => setView('Browser')}>
            <img src={checkoutProof} alt="" /><span>Checkout screenshot</span>
          </button>
          {messages.map((message, index) => <WorkspaceMessage key={index} kind="user" author="You">{message}</WorkspaceMessage>)}
        </div>
        <form className="tour-workspace-composer" onSubmit={event => {
          event.preventDefault();
          const message = draft.trim();
          if (!message) return;
          setMessages(items => [...items, message]);
          setDraft('');
        }}>
          <NewChatComposerFrame className="tour-composer-surface">
            <input aria-label={`Message ${chat.agent}`} placeholder={`Message ${chat.agent}…`} maxLength={140}
              value={draft} onChange={event => setDraft(event.target.value)} />
            <button type="submit" aria-label="Send demo message" disabled={!draft.trim()}><ChatComposerSendIcon size={16} /></button>
          </NewChatComposerFrame>
        </form>
      </section>
    </div>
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
