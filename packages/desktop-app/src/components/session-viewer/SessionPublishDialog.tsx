import type { AgentConfig } from '@aglit-ai/types';

import { ChatTab } from '../../pages/agent/components/tabs/ChatTab';
import { Dialog } from '../Dialog';

interface SessionPublishDialogProps {
  isOpen: boolean;
  agent: AgentConfig | null;
  onClose: () => void;
}

export function SessionPublishDialog({ isOpen, agent, onClose }: SessionPublishDialogProps) {
  if (!isOpen || !agent) {
    return null;
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={`Publish ${agent.name?.trim() || 'Agent'}`}
      maxWidth="5xl"
    >
      <div className="max-h-[70vh] overflow-y-auto">
        <ChatTab item={agent} />
      </div>
    </Dialog>
  );
}
