import { useState } from 'react';
import { CheckCircle2, FileText, FolderSync, GitBranch, BookOpen } from 'lucide-react';
import checkoutProof from './homepage-checkout-proof.jpg';
import './HomeSwarmDemo.css';

const changes = [
  { agent: 'James', task: 'Illustrate the order summary', device: 'MacBook Pro', proof: 'Added a screenshot showing the quantity and total for two notebooks.' },
  { agent: 'Maya', task: 'Explain email receipts', device: 'Windows PC', proof: 'Added “Look for your receipt at the email address you entered at checkout.”' },
  { agent: 'Jules', task: 'Clarify the order total', device: 'Mac mini', proof: 'Added “Check the quantity, shipping fee and total before placing your order.”' },
] as const;

export function HomeSwarmDemo() {
  const [applied, setApplied] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [proof, setProof] = useState<number | null>(null);
  return (
    <div className="tour-swarm">
      <div className="tour-swarm-meta">
        <div><FolderSync size={18} aria-hidden="true" /><span><strong>Shared folder</strong><small>Northline / Guides</small></span></div>
        <div><BookOpen size={18} aria-hidden="true" /><span><strong>Shared document</strong><small>checkout.md</small></span></div>
      </div>
      <div className="tour-swarm-rows">
        {changes.map((change, index) => (
          <div className="tour-swarm-row" key={change.agent}>
            <span className="tour-swarm-avatar" data-agent={index} aria-hidden="true">{change.agent[0]}</span>
            <div><strong>{change.task}</strong><small>{change.agent} · {change.device}</small></div>
            <button type="button" aria-label={`View proof for ${change.task}`} aria-pressed={proof === index} onClick={() => setProof(proof === index ? null : index)}><CheckCircle2 size={16} aria-hidden="true" /> Proof</button>
          </div>
        ))}
      </div>
      {proof !== null && <div className="tour-swarm-detail"><strong>{changes[proof].task}</strong><p>{changes[proof].proof}</p>{proof === 0 && <img src={checkoutProof} alt="Sample checkout confirmation for two notebooks" />}</div>}
      <div className="tour-swarm-status" role="status"><GitBranch size={17} aria-hidden="true" /><span>{applied ? 'Receipt section synced. James and Jules both edited the order summary.' : 'Three agents drafted changes to checkout.md in parallel.'}</span></div>
      <div className="tour-swarm-actions">
        <button type="button" onClick={() => { setApplied(!applied); setRecovery(false); }}>{applied ? 'Start over' : 'Sync drafts'}</button>
        {applied && <button type="button" aria-expanded={recovery} onClick={() => setRecovery(!recovery)}>Review overlap</button>}
      </div>
      {applied && recovery && <div className="tour-swarm-detail"><strong>Order summary · Both drafts saved</strong><p><FileText size={14} aria-hidden="true" /> James · Screenshot of the order summary</p><p><FileText size={14} aria-hidden="true" /> Jules · Checklist for verifying the total</p></div>}
    </div>
  );
}
