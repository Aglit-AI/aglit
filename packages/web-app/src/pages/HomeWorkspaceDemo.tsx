import { CheckoutPage, Notebook, checkoutEdit, initialCheckout, suggestions, total, type Checkout } from './HomeCheckout';
import { useId, useState, type ReactNode } from 'react';
import { Globe, Headphones, ImageIcon, Monitor, ShieldCheck, Terminal } from 'lucide-react';
import { DemoCharacter, changeCharacter, characterPhrases, originalCharacter, ChatCard, ChatComposerSendIcon, ChatParticipantAvatar, getChatCardBubbleClass, NewChatComposerFrame, StreamPreviewThumbnailFrame } from '@aglit-ai/runtime-ui/homepage-demo';
import checkoutProof from './homepage-checkout-proof.jpg';
import { HomeVoiceDemo, homeConversationExamples } from './HomeConversationDemo';
import { HomeSharedDesktop } from './HomeSharedDesktop';
import { HomeTourDialog } from './HomeTourDialog';
import { DemoSuggestions, Festival, BudgetSummary, demoDefaults, projectEdit, projectSummary, phrasesFor, revenue, guidance } from '@aglit-ai/runtime-ui/homepage-demo';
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
      <CharacterChat />
      <CheckoutChat />
      <EventChat project="title" />
      <EventChat project="tickets" />
    </div>
  );
}

type DemoProps = {
  initialIndex: number;
  title: string;
  introduction: string;
  summary: string;
  address: string;
  examples: string[];
  apply: (input: string) => boolean;
  thumbnail: ReactNode;
  page: ReactNode;
  terminalPreview: ReactNode;
  terminal: ReactNode;
  proof: ReactNode;
  proofLabel: string;
  help: (input: string) => string;
};

function CharacterChat() {
  const [character, setCharacter] = useState(originalCharacter);
  const {hat, face, color} = character;
  return <WorkspaceChat
    initialIndex={0}
    title="Character designer"
    introduction="Let’s give this robot a new look."
    address="studio.example/robot"
    summary={[hat, face, color].join(' · ')}
    examples={characterPhrases(character)}
    help={input => guidance('character', input, {...demoDefaults, character: [hat, face, color].join(' ')})}
    apply={input => {
      const next = changeCharacter(character, input);
      if (!next) return false;
      setCharacter(next);
      return true;
    }}
    thumbnail={<DemoCharacter character={character} />}
    page={<DemoCharacter character={character} height="clamp(180px, 36dvh, 330px)" />}
    terminalPreview={<code>$ avatar<br />{hat}<br />{face}<br />{color}</code>}
    terminal={<div className="tour-terminal">
      <code>$ cat avatar.json</code>
      <pre>{JSON.stringify(character, null, 2)}</pre>
    </div>}
    proof={<DemoCharacter character={originalCharacter} height="min(50dvh, 390px)" />}
    proofLabel="Original character"
  />;
}

function CheckoutChat() {
  const [order, setOrder] = useState(initialCheckout);
  const [checked, setChecked] = useState<Checkout | null>(null);
  const ranChecks = checked === order;
  const amount = '$' + total(order);
  const summary = order.quantity + ' × ' + order.cover + (order.express ? ' + express' : '') + ' · ' + amount;
  function change(patch: Partial<Checkout>) {
    setOrder(current => ({...current, receipt: false, ...patch}));
  }
  const checks = [
    {label: 'Notebook count', valid: [1, 2, 3].includes(order.quantity)},
    {label: 'Order total', valid: total(order) - (order.express ? 8 : 0) === order.quantity * 24},
  ];
  return <WorkspaceChat
    initialIndex={1}
    title="Store checkout"
    introduction="Change the order and I’ll recalculate the total."
    address="northline.example/checkout"
    summary={summary}
    examples={suggestions(order)}
    help={() => 'Try a cover color, 1–3 notebooks, free or express shipping, or “Reset checkout”.'}
    apply={input => {
      const patch = checkoutEdit(input);
      if (!patch) return false;
      change(patch);
      return true;
    }}
    thumbnail={<span className="tour-shop-mini"><Notebook order={order}/><strong>{amount}</strong></span>}
    page={<CheckoutPage order={order} change={change} />}
    terminalPreview={<code>$ cart<br />{order.quantity} × $24<br />{order.express ? '+ $8' : 'free ship'}<br />{amount}</code>}
    terminal={<div className="tour-terminal">
      <code>$ cart<br />{summary}<br />$ check checkout</code>
      <div role="status">{ranChecks ? checks.map(check => <span key={check.label}>
        {check.valid ? '✓' : '✗'} {check.label}
      </span>) : <span>Ready to check the current order.</span>}</div>
      <button type="button" onClick={() => setChecked(order)}>{ranChecks ? 'Run again' : 'Run sample checks'}</button>
    </div>}
    proof={<img className="tour-dialog-proof" src={checkoutProof} alt="Sample checkout confirmation" />}
    proofLabel="Original screenshot"
  />;
}

function TicketSheet({ tickets }: { tickets: string }) {
  return <div className="tour-ticket-sheet">
    <strong>Ticket revenue</strong>
    <table>
      <thead><tr><th>Tickets</th><th>Price</th><th>Revenue</th></tr></thead>
      <tbody><tr><td>{tickets}</td><td>$40</td><td>{revenue(tickets)}</td></tr></tbody>
    </table>
    <p>{tickets} of 500 tickets toward the sales goal</p>
    <progress max={500} value={Number(tickets)} aria-label="Sales goal" />
  </div>;
}

function EventChat({ project }: {project: 'title' | 'tickets'}) {
  const [data, setData] = useState(demoDefaults);
  const site = project === 'title';
  const {title, palette, tickets} = data;
  const page = (values: typeof data) => site
    ? <div className="tour-festival"><Festival title={values.title} palette={values.palette}/></div>
    : <TicketSheet tickets={values.tickets}/>;
  return <WorkspaceChat
    initialIndex={site ? 2 : 3}
    title={site ? 'Festival website' : 'Ticket budget'}
    introduction={site ? 'Rename the festival or change its colors.' : 'Set ticket sales and I’ll calculate revenue.'}
    address={site ? 'festival.example' : 'sheets.example/budget'}
    summary={projectSummary(project, data)}
    examples={phrasesFor(project, data)}
    help={input => guidance(project, input, data)}
    apply={input => {
      const patch = projectEdit(project, data, input);
      if (!patch) return false;
      setData(current => ({...current, ...patch}));
      return true;
    }}
    thumbnail={site ? <Festival title={title} palette={palette} mini/> : <BudgetSummary tickets={tickets}/>}
    page={page(data)}
    terminalPreview={site ? <code>$ site<br/>{title}<br/>{palette}</code> :
      <code>$ sales<br/>{tickets} × $40<br/>{revenue(tickets)}</code>}
    terminal={<div className="tour-terminal">{site ?
      <><code>$ cat festival.json</code><pre>{JSON.stringify({title, palette}, null, 2)}</pre></> :
      <><code>$ cat budget.csv</code><pre>tickets,price,revenue<br/>{tickets},40,{Number(tickets)*40}</pre></>}
    </div>}
    proof={page(demoDefaults)} proofLabel={site ? 'Original website' : 'Original budget'}
  />;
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

function WorkspaceChat({ initialIndex, title, introduction, summary, address, examples,
  apply, thumbnail, page, terminalPreview, terminal, proof, proofLabel, help }: DemoProps) {
  const streamId = useId();
  const {agent: agentName, device} = homeConversationExamples[initialIndex];
  const [view, setView] = useState<StreamName | 'Voice' | 'Proof' | null>(null);
  const [draft, setDraft] = useState('');
  const [lastRequest, setLastRequest] = useState('');
  const [tip, setTip] = useState('');
  function submit(text: string) {
    if (!text.trim()) return;
    setTip(apply(text) ? '' : help(text));
    setLastRequest(text.trim());
    setDraft('');
  }
  function toggleView(next: StreamName | 'Voice' | 'Proof') {
    setView(current => current === next ? null : next);
  }
  const phrases = <DemoSuggestions label={'Try an edit with ' + agentName} examples={examples} submit={submit} />;
  const streamOpen = view === 'Browser' || view === 'Desktop' || view === 'Terminal';
  return (
    <section className="tour-workspace-thread aglit-web-mini-chat" aria-label={agentName + ' conversation'}>
      <header>
        <ChatParticipantAvatar name={agentName} compact />
        <div><strong>{agentName} · {title}</strong><small>{device}</small></div>
      </header>
      <div className="tour-stream-thumbnails" role="group" aria-label={agentName + ' stream thumbnails'}>
        {streams.map(({ name, icon: StreamIcon }) => {
          const label = name;
          const Icon = StreamIcon;
          return (
          <button key={name} type="button" aria-label={`${label} stream for ${agentName}`}
            aria-haspopup="dialog" onClick={() => toggleView(name)}>
            <StreamPreviewThumbnailFrame className="tour-stream-thumbnail" label={label} icon={<Icon size={10} />}
              selected={view === name}>
              <div className="tour-stream-visual" data-kind={name} aria-hidden="true">
                {name === 'Terminal' ? terminalPreview : thumbnail}
              </div>
            </StreamPreviewThumbnailFrame>
          </button>
          );
        })}
      </div>
      {view && (
        <HomeTourDialog id={streamId} title={`${view} · ${device}`} closeLabel="Close stream preview"
          onDismiss={() => setView(null)}>
          {streamOpen && <div className="tour-preview-tabs" role="group" aria-label="Switch stream">
            {streams.map(({name, icon: Icon}) => <button key={name} type="button" aria-pressed={view === name}
              onClick={() => setView(name)}><Icon size={14}/>{name}</button>)}
          </div>}
          <div className="tour-workspace-stream" data-view={view}>
          {view === 'Desktop' && (
            <HomeSharedDesktop platform={device.startsWith('Windows') ? 'windows' : 'mac'} humanControls={false} showComposer={false} windowAddress={address}>
              {page}
            </HomeSharedDesktop>
          )}
          {view === 'Browser' && page}
          {view === 'Terminal' && terminal}
          {view === 'Voice' && <HomeVoiceDemo selected={initialIndex} />}
          {view === 'Proof' && proof}
          </div>
          {streamOpen && <div className="tour-stream-edits">
            <strong aria-live="polite">{summary}</strong>
            {phrases}
          </div>}
        </HomeTourDialog>
      )}
      <div className="tour-workspace-messages">
        {lastRequest && <WorkspaceMessage kind="user" author="You">{lastRequest}</WorkspaceMessage>}
        <div aria-live="polite"><WorkspaceMessage kind="reply" author={agentName}>
          {tip || (lastRequest ? summary : introduction)}
        </WorkspaceMessage></div>
        <button type="button" className="tour-workspace-proof" aria-haspopup="dialog" onClick={() => toggleView('Proof')}>
          <ImageIcon size={15} aria-hidden="true" /> {proofLabel}
        </button>
      </div>
      <div className="tour-suggestion-row">{phrases}</div>
      <form className="tour-workspace-composer" aria-label={'Chat with ' + agentName}
        onSubmit={event => {event.preventDefault(); submit(draft);}}>
        <NewChatComposerFrame className="tour-composer-surface">
          <input aria-label={`Message ${agentName}`} placeholder={`Message ${agentName}…`} value={draft}
            onChange={event => setDraft(event.target.value)} maxLength={80} autoComplete="off" />
          <button type="submit" aria-label={`Send to ${agentName}`} disabled={!draft.trim()}><ChatComposerSendIcon size={16} /></button>
        </NewChatComposerFrame>
        <button type="button" className="tour-workspace-voice-toggle" aria-label={`Voice preview for ${agentName}`}
          aria-haspopup="dialog" onClick={() => toggleView('Voice')}><Headphones size={15} /></button>
      </form>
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
