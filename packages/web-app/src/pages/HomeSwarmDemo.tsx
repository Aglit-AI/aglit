import { useState } from 'react';
import { CheckCircle2, FileCode2, FolderSync, GitBranch, KeyRound } from 'lucide-react';
import checkoutProof from './homepage-checkout-proof.jpg';
import './HomeSwarmDemo.css';

const changes = [
  { agent: 'James', task: 'Update checkout', file: 'src/checkout.tsx', proof: 'Quantity updates the order total and the confirmation shows the selected quantity.' },
  { agent: 'Maya', task: 'Add receipt checks', file: 'tests/receipt.test.ts', proof: 'The receipt suite passed all four checks.' },
  { agent: 'Jules', task: 'Improve checkout copy', file: 'src/checkout.tsx', proof: 'The order confirmation labels passed the accessibility check.' },
] as const;

export function HomeSwarmDemo() {
  const [applied, setApplied] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [proof, setProof] = useState<number | null>(null);
  return (
    <div className="tour-swarm">
      <div className="tour-swarm-meta">
        <div><FolderSync size={18} aria-hidden="true" /><span><strong>Shared folder</strong><small>Northline workspace · 3 computers</small></span></div>
        <div><KeyRound size={18} aria-hidden="true" /><span><strong>Shared credential</strong><small>Git access grant · Northline repository only</small></span></div>
      </div>
      <div className="tour-swarm-rows">
        {changes.map((change, index) => (
          <div className="tour-swarm-row" key={change.agent}>
            <span className="tour-swarm-avatar" data-agent={index} aria-hidden="true">{change.agent[0]}</span>
            <div><strong>{change.task}</strong><small>{change.agent} · <code>{change.file}</code></small></div>
            <button type="button" aria-label={`View proof for ${change.task}`} aria-pressed={proof === index} onClick={() => setProof(proof === index ? null : index)}><CheckCircle2 size={16} aria-hidden="true" /> Proof</button>
          </div>
        ))}
      </div>
      {proof !== null && <div className="tour-swarm-detail"><strong>{changes[proof].task}</strong><p>{changes[proof].proof}</p>{proof === 0 && <img src={checkoutProof} alt="Sample checkout confirmation for two notebooks" />}</div>}
      <div className="tour-swarm-status" role="status"><GitBranch size={17} aria-hidden="true" /><span>{applied ? 'Receipt checks synced. Both checkout versions are retained in recovery.' : 'Three concurrent changes ready to sync.'}</span></div>
      <div className="tour-swarm-actions">
        <button type="button" onClick={() => { setApplied(!applied); setRecovery(false); }}>{applied ? 'Reset demo' : 'Sync sample changes'}</button>
        {applied && <button type="button" aria-expanded={recovery} onClick={() => setRecovery(!recovery)}>Review overlap</button>}
      </div>
      {applied && recovery && <div className="tour-swarm-detail"><strong>Both versions retained</strong><p><FileCode2 size={14} aria-hidden="true" /> James · Updated quantity handling</p><p><FileCode2 size={14} aria-hidden="true" /> Jules · Revised confirmation copy</p></div>}
    </div>
  );
}
