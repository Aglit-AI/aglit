import { useEffect } from 'react';
import { DevSwarmReview } from './DevSwarmReview';

type Props = { employeeId: string; teamId?: string; path: string; onClose(): void };

export function ProjectSyncDialog({ employeeId, teamId, path, onClose }: Props) {
  useEffect(() => {
    // The composer must release the keyboard before this full-page dialog opens.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);

  return <DevSwarmReview employeeId={employeeId} teamId={teamId} path={path} onClose={onClose} />;
}
