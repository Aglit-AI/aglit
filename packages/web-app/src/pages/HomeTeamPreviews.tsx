import { Check, FileText, FolderSync, KeyRound, ShieldCheck, Users } from 'lucide-react';
import { SecuritySectionCard } from '../../../shared-ui/src/components/security/SecuritySectionCard';
import './HomeTeamPreviews.css';

// Static examples reuse the product's settings surfaces without mounting account controls.
export function HomeTeamPreview({ kind, compact = false }: { kind: 'team-management' | 'team-sync'; compact?: boolean }) {
  const teams = kind === 'team-management';
  return (
    <figure className="home-product-preview home-team-preview" aria-label={teams ? 'Example team membership and invitation preview' : 'Example files and selected credentials shared with agents'}>
      <div className="home-team-preview-plane">
        <SecuritySectionCard variant="settings" className="home-team-preview-card"
          title={teams ? (compact ? 'Members and access' : 'Design team') : 'Shared workspace'}
          icon={teams ? <Users size={18} /> : <FolderSync size={18} />}>
          {!compact && <div className="home-team-preview-tabs"><span>{teams ? 'Members' : 'Files'}</span><span>{teams ? 'Agents' : 'Credentials'}</span></div>}
          <div className="home-team-preview-rows">
            {(teams ? [
              ['AL', 'Alex Morgan', 'Administrator'],
              ['JR', 'Jordan Rivera', 'Member'],
              ['SK', 'Sam Kim', 'Invited'],
            ] : [
              ['file', 'brand-guidelines.md', 'Synced'],
              ['file', 'website', 'Synced'],
              ['key', 'github.com', 'Shared'],
            ]).map(([icon, name, status]) => (
              <div className="home-team-preview-row" key={name}>
                <span className="home-team-preview-icon">{icon === 'file' ? <FileText size={16} /> : icon === 'key' ? <KeyRound size={16} /> : icon}</span>
                <span>{name}</span><span className="home-team-preview-status">{status}</span>
              </div>
            ))}
          </div>
        </SecuritySectionCard>
        {!compact && <SecuritySectionCard variant="settings" className="home-team-preview-card home-team-preview-front"
          title={teams ? 'Access by invitation' : 'Ready on your agents'}
          icon={teams ? <ShieldCheck size={18} /> : <Check size={18} />}>
          <div className="home-team-preview-detail">{teams ? 'You choose who joins your team.' : 'MacBook Pro · Windows PC · Mac mini'}</div>
          <div className="home-team-preview-detail">{teams ? 'Manage membership. Revoke access anytime.' : 'Project files and selected credentials.'}</div>
        </SecuritySectionCard>}
      </div>
    </figure>
  );
}
